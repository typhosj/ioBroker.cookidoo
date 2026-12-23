import { randomUUID } from 'node:crypto';
import * as utils from '@iobroker/adapter-core';
import { Api } from './lib/api';
import { Auth } from './lib/auth';
import {
    CommandQueue,
    areaOf,
    commandOfState,
    isCommand,
    messageFromState,
    parseCommand,
    runCommand,
    type CommandName,
    type CommandResult,
} from './lib/commands';
import { normalizeConfig, type Settings } from './lib/config';
import { DAY_MS, addDays, localDay } from './lib/days';
import { RingBuffer, buildDiagnostics } from './lib/diagnostics';
import { Http } from './lib/http';
import { LiveTracker, applianceId, decodeCookState, normalDeviceId, restartValues, type LiveValues } from './lib/live';
import {
    MAX_ENTRIES,
    MAX_PAGES,
    calendarValues,
    cap,
    collectionsValues,
    mergeWeeks,
    pagesToRead,
    parseCollections,
    parseModels,
    parseMonitored,
    parseOwnRecipes,
    parseShopping,
    parseSubscriptions,
    parseWeek,
    recipesValues,
    shoppingValues,
    type Collection,
    type CollectionKind,
    type DayPlan,
    type OwnRecipe,
    type Values,
} from './lib/mapping';
import {
    APPLIANCE_STATES,
    AREAS,
    AREA_STATES,
    CHANNELS,
    INFO_STATES,
    PUSH_STATE,
    SEARCH_STATES,
    SESSION_STATES,
    type Area,
    type StateDef,
} from './lib/objects';
import { PushChannel, defaultFactory } from './lib/push';
import { languageOf, text, type Lang } from './lib/texts';
import {
    BACKOFF_STEPS_MS,
    CookidooError,
    Latest,
    Serial,
    allFailed,
    errorText,
    isAuth,
    isOutage,
    isRecord,
    nextBackoff,
    type Timers,
} from './lib/util';

/** More than a household has; bounds the objects that unexpected appliance IDs can create. */
const MAX_APPLIANCES = 20;
/** Live writes waiting at most; pushes beyond are dropped, the next one brings the current state. */
const MAX_LIVE_WAITING = 100;
/** Longest cleanup on unload; common.stopTimeout is 4 s. */
const UNLOAD_WAIT_MS = 3000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Answer = ({ ok: true } & CommandResult) | { ok: false; error: string };

/**
 * True when an object has settings of another adapter, e.g. history. Admin sets removed ones to null.
 *
 * @param object object of this adapter
 */
function hasCustom(object: ioBroker.Object): boolean {
    const custom: unknown = object.common?.custom;
    return isRecord(custom) && Object.values(custom).some(isRecord);
}

class Cookidoo extends utils.Adapter {
    private settings: Settings | undefined;
    /** Undefined until the start is done, and again after Cookidoo rejected the credentials. */
    private api: Api | undefined;
    private auth: Auth | undefined;
    private http: Http | undefined;
    private pollTimer: ioBroker.Timeout | undefined;
    private backoffMs: number | undefined;
    private outage = false;
    private stopped = false;
    private accountAt = 0;
    private models: string[] = [];
    private subscriptionLevel: string | null = null;
    private ownRecipes = new Map<string, OwnRecipe>();
    /** Last raw answers, for the structure part of the diagnostics file. */
    private readonly raw: Record<string, unknown> = {};
    private readonly warned = new Set<string>();
    /** Appliances whose objects were created or checked in this run. */
    private readonly appliances = new Set<string>();
    /** Every known appliance by object ID, with its whole ID once Cookidoo has named it in this run. */
    private readonly deviceIds = new Map<string, string | undefined>();
    private readonly pushes = new RingBuffer<unknown>(20);
    private readonly queue = new CommandQueue(20);
    private live: LiveTracker | undefined;
    private push: PushChannel | undefined;
    private pushStarting = false;
    private pushProblem = false;
    /** The unreachable push service was reported and has not worked since. */
    private pushBlocked = false;
    private pushConnected = false;
    /** A poll and the refresh after a command may fetch the same area at the same time. */
    private readonly fetches = new Latest();
    private readonly areaWrites = new Serial();
    /** Live writes run one after another, in push order. */
    private readonly liveWrites = new Serial();
    private readonly statusWrites = new Serial();
    private lang: Lang = 'en';
    private readonly timers: Timers = {
        set: (callback, ms) => this.setTimeout(callback, ms),
        clear: handle => this.clearTimeout(handle as ioBroker.Timeout | undefined),
    };

    public constructor(options: Partial<utils.AdapterOptions> = {}) {
        super({ ...options, name: 'cookidoo' });
        this.on('ready', () => {
            this.onReady().catch((e: unknown) => {
                if (this.stopped) {
                    return;
                }
                this.api = undefined;
                this.log.error(`Start failed: ${errorText(e)}. The adapter stays idle; restart the instance.`);
            });
        });
        this.on('stateChange', (id, state) => this.onStateChange(id, state));
        this.on('message', obj => {
            this.onMessage(obj).catch((e: unknown) => this.log.warn(`Message not answered: ${errorText(e)}`));
        });
        this.on('unload', callback => this.onUnload(callback));
    }

    // ---- lifecycle

    private async onReady(): Promise<void> {
        await this.setStatus('info.connection', false);
        // Left over from a crash; the state exists only when the live area was on.
        if (await this.getObjectAsync('info.pushConnected')) {
            await this.setStatus('info.pushConnected', false);
        }
        // Before the settings are checked: the diagnostics button is answered without valid ones, too.
        this.lang = languageOf((await this.getForeignObjectAsync('system.config'))?.common.language);
        if (this.stopped) {
            return;
        }
        const { settings, problems, warnings } = normalizeConfig(this.config);
        warnings.forEach(w => this.log.warn(w));
        if (!settings) {
            problems.forEach(p => this.log.error(`${p} The adapter stays idle until the settings change.`));
            return;
        }
        this.settings = settings;
        // Before objects are deleted: states kept for their custom settings must not show cooking forever.
        await this.endInterruptedCooking();
        await this.createObjects(settings);
        const stored = await this.readSecret('session.refreshToken');
        if (settings.live) {
            await this.setStatus('info.pushConnected', false);
        }
        if (this.stopped) {
            return;
        }

        const http = new Http();
        this.http = http;
        const auth = new Auth(http, { email: settings.email, password: settings.password, locale: settings.locale });
        this.auth = auth;
        // writeSecret logs its own errors; Auth would swallow them.
        auth.onTokens = tokens =>
            void this.writeSecret(
                'session.refreshToken',
                JSON.stringify({ email: settings.email, token: tokens.refreshToken }),
            );
        if (isRecord(stored) && stored.email === settings.email && typeof stored.token === 'string') {
            auth.restore(stored.token);
        }

        if (settings.live) {
            this.live = new LiveTracker(this.timers, Date.now, (id, values) =>
                this.chainLive(() => this.writeLive(id, values)),
            );
            this.push = new PushChannel({
                factory: defaultFactory,
                register: token => this.registerPush(token),
                unregister: async token => {
                    await this.api?.unregisterToken(token);
                },
                saveCredentials: json => void this.writeSecret('session.fcmCredentials', json),
                saveSeen: ids => this.write('session.receivedPushes', JSON.stringify(ids)),
                onMessage: (data, payload) => this.onPush(data, payload),
                onConnected: connected => {
                    this.pushConnected = connected;
                    void this.setStatus('info.pushConnected', connected);
                },
                log: this.log,
            });
        }
        this.api = new Api(http, auth, settings.locale);
        // Areas that are switched off, too: a command state kept for its custom settings answers in the log.
        for (const def of [...SEARCH_STATES, ...AREAS.flatMap(area => AREA_STATES[area])]) {
            if (def.write && !this.stopped) {
                await this.subscribeStatesAsync(def.id);
            }
        }
        await this.cycle();
    }

    private onUnload(callback: () => void): void {
        this.stopped = true;
        this.clearTimeout(this.pollTimer);
        this.live?.stop();
        // From here on only the push token can be removed, with a refreshed login if needed.
        this.http?.close(true);
        // Adapter timers do not start during unload; AbortSignal.timeout bounds the wait.
        const deadline = new Promise<void>(resolve =>
            AbortSignal.timeout(UNLOAD_WAIT_MS).addEventListener('abort', () => resolve()),
        );
        const cleanup = Promise.allSettled([
            this.push?.stop(true),
            this.queue.stop(),
            this.setStatus('info.connection', false),
            this.settings?.live ? this.setStatus('info.pushConnected', false) : undefined,
        ]);
        void Promise.race([cleanup, deadline]).finally(() => {
            this.http?.close();
            callback();
        });
    }

    /**
     * Stops all work after Cookidoo rejected the credentials; repeating the login could lock the account.
     *
     * @param error the rejection
     */
    private async rejectCredentials(error: CookidooError): Promise<void> {
        if (!this.api || this.stopped) {
            return;
        }
        this.api = undefined;
        this.clearTimeout(this.pollTimer);
        this.log.error(
            `${error.message.replace(/\.?$/, '.')} The adapter stays idle until the settings change or it is restarted.`,
        );
        await this.push?.stop(false).catch((e: unknown) => this.log.debug(`Push channel: ${errorText(e)}`));
        await this.setStatus('info.connection', false);
    }

    /**
     * Writes a connection indicator, in call order; true is not written any more after unload began.
     *
     * @param id state ID
     * @param value connected or not
     */
    private async setStatus(id: 'info.connection' | 'info.pushConnected', value: boolean): Promise<void> {
        try {
            await this.statusWrites.run(async () => {
                if (!value || !this.stopped) {
                    await this.setStateChangedAsync(id, value, true);
                }
            });
        } catch (e) {
            this.log.debug(`${id} not written: ${errorText(e)}`);
        }
    }

    /**
     * Writes a changed value, unless the unload began.
     *
     * @param id state ID
     * @param value value
     */
    private async write(id: string, value: ioBroker.StateValue): Promise<void> {
        if (!this.stopped) {
            await this.setStateChangedAsync(id, value, true);
        }
    }

    // ---- objects

    /**
     * Creates a missing object, unless the unload began.
     *
     * @param id object ID
     * @param object the object
     */
    private async ensureObject(id: string, object: ioBroker.SettableObject): Promise<void> {
        if (!this.stopped) {
            await this.setObjectNotExistsAsync(id, object);
        }
    }

    private async ensureState(prefix: string, def: StateDef): Promise<void> {
        const common: ioBroker.StateCommon = {
            name: def.name,
            type: def.type,
            role: def.role,
            read: def.read,
            write: def.write,
        };
        if (def.unit) {
            common.unit = def.unit;
        }
        if (def.states) {
            common.states = def.states;
        }
        await this.ensureObject(`${prefix}${def.id}`, { type: 'state', common, native: {} });
    }

    private async createObjects(settings: Settings): Promise<void> {
        await this.ensureObject('session', {
            type: 'channel',
            common: { name: CHANNELS.session },
            native: {},
        });
        for (const def of [...INFO_STATES, ...SESSION_STATES]) {
            await this.ensureState('', def);
        }
        await this.ensureObject('search', { type: 'channel', common: { name: CHANNELS.search }, native: {} });
        for (const def of SEARCH_STATES) {
            await this.ensureState('', def);
        }
        for (const area of AREAS) {
            if (settings[area]) {
                await this.ensureObject(area, {
                    type: 'channel',
                    common: { name: CHANNELS[area] },
                    native: {},
                });
                for (const def of AREA_STATES[area]) {
                    await this.ensureState('', def);
                }
            } else {
                await this.removeOwn(area);
            }
        }
        if (settings.live) {
            await this.ensureState('', PUSH_STATE);
            // A folder: devices must not lie below a channel.
            await this.ensureObject('appliances', {
                type: 'folder',
                common: { name: CHANNELS.appliances },
                native: {},
            });
        } else {
            await this.removeOwn('appliances');
            await this.removeOwn(PUSH_STATE.id);
        }
    }

    /**
     * Deletes one object of this adapter and what lies below it. States with custom settings, such as
     * those of a history adapter, stay together with their parents: a deletion would lose the settings.
     *
     * @param id area, `appliances` or `info.pushConnected`
     */
    private async removeOwn(id: string): Promise<void> {
        if (!(await this.getObjectAsync(id))) {
            return;
        }
        const root = `${this.namespace}.${id}`;
        const own = Object.entries(await this.getAdapterObjectsAsync()).filter(
            ([key]) => key === root || key.startsWith(`${root}.`),
        );
        const custom = own.filter(([, object]) => hasCustom(object)).map(([key]) => key);
        const isKept = (key: string): boolean => custom.some(c => c === key || c.startsWith(`${key}.`));
        if (custom.length) {
            for (const [key] of own) {
                // What lies below a deleted object goes with it.
                if (!isKept(key) && isKept(key.slice(0, key.lastIndexOf('.'))) && !this.stopped) {
                    await this.delObjectAsync(key, { recursive: true });
                }
            }
            this.log.warn(
                `${id} is switched off in the instance settings, but states with custom settings (e.g. history) were kept: ` +
                    `${custom.map(key => key.slice(this.namespace.length + 1)).join(', ')}. ` +
                    'They are no longer updated; delete them by hand if you do not need them.',
            );
            return;
        }
        if (!this.stopped) {
            await this.delObjectAsync(id, { recursive: true });
            // js-controller skips a protected object without an error.
            if (await this.getObjectAsync(id)) {
                this.log.warn(`${id} is switched off but could not be removed; it keeps its last values.`);
            } else {
                this.log.info(`Removed ${id}: switched off in the instance settings.`);
            }
        }
    }

    /**
     * True when the live state of an appliance may be shown; false for a new one beyond MAX_APPLIANCES.
     *
     * @param id object ID
     * @param deviceId whole ID, which must not be logged
     */
    private admitAppliance(id: string, deviceId: string): boolean {
        if (!this.deviceIds.has(id) && this.deviceIds.size >= MAX_APPLIANCES) {
            this.warnOnce(
                `More than ${MAX_APPLIANCES} appliances: new ones are ignored. Delete unused ones below "appliances" and restart the instance.`,
            );
            return false;
        }
        const known = this.deviceIds.get(id);
        if (known !== undefined && known !== deviceId) {
            this.warnOnce(`Two appliances share the object ID ${id}, their live states overwrite each other.`);
        }
        this.deviceIds.set(id, known ?? deviceId);
        return true;
    }

    private async ensureAppliance(id: string): Promise<void> {
        if (this.appliances.has(id)) {
            return;
        }
        const name = this.models.length === 1 ? `Thermomix ${this.models[0]}` : 'Thermomix';
        await this.ensureObject(`appliances.${id}`, { type: 'device', common: { name }, native: {} });
        for (const def of APPLIANCE_STATES) {
            await this.ensureState(`appliances.${id}.`, def);
        }
        this.appliances.add(id);
    }

    // ---- polling

    private async cycle(): Promise<void> {
        this.pollTimer = undefined;
        let delay: number | undefined;
        try {
            delay = await this.runCycle();
        } catch (e) {
            this.log.error(`Poll cycle failed: ${errorText(e)}. Next attempt in 15 min.`);
            delay = BACKOFF_STEPS_MS[BACKOFF_STEPS_MS.length - 1];
        }
        if (delay !== undefined && !this.stopped && this.api) {
            this.pollTimer = this.setTimeout(() => void this.cycle(), delay);
        }
    }

    /** One cycle; resolves with the delay to the next one, or undefined to stop polling. */
    private async runCycle(): Promise<number | undefined> {
        const { settings, api } = this;
        if (!settings || !api) {
            return undefined;
        }
        /** Unload began, or a command found the credentials rejected. */
        const over = (): boolean => this.stopped || this.api !== api;
        const results: boolean[] = [];
        /** The failure was already reported as a problem of the live state. */
        let reported = false;
        try {
            for (const area of AREAS) {
                if (settings[area] && !over()) {
                    results.push(await this.loadArea(area));
                }
            }
            // After the lists, which do not depend on it; before the live state, which names appliances.
            if (!over() && Date.now() - this.accountAt >= DAY_MS) {
                const account = [await this.loadSubscription(api), !over() && (await this.loadModels(api))];
                results.push(...account);
                if (!account.includes(false)) {
                    this.accountAt = Date.now();
                }
            }
            if (settings.live && !over()) {
                results.push(await this.updateLive(api));
            }
            if (allFailed(results) && !(this.onlyLive && this.pushConnected && this.push?.registered)) {
                reported = this.onlyLive;
                throw new CookidooError('request', 'no request of this cycle succeeded');
            }
        } catch (e) {
            if (over()) {
                return undefined;
            }
            if (isAuth(e)) {
                await this.rejectCredentials(e);
                return undefined;
            }
            this.backoffMs = nextBackoff(this.backoffMs);
            // Commands may have used up more login attempts than the polls: come back when the login may.
            const delay = Math.max(this.backoffMs, this.auth?.retryIn() ?? 0);
            const message = `${errorText(e)}. Next attempt in ${Math.ceil(delay / 60_000)} min.`;
            if (this.outage || reported) {
                this.log.debug(`Cookidoo still not usable: ${message}`);
            } else {
                this.outage = true;
                this.log.warn(`Cookidoo not usable: ${message}`);
            }
            await this.setStatus('info.connection', false);
            return delay;
        }
        if (over()) {
            return undefined;
        }
        // Without any request (all areas off, account still fresh) the last result stands.
        if (results.length) {
            await this.reportSuccess();
        }
        return settings.pollMinutes * 60_000;
    }

    /** No list is switched on, so the live state alone decides about `info.connection`. */
    private get onlyLive(): boolean {
        return !AREAS.some(area => this.settings?.[area]);
    }

    private async reportSuccess(): Promise<void> {
        this.backoffMs = undefined;
        if (this.outage) {
            this.outage = false;
            this.log.info('Cookidoo is usable again.');
        }
        await this.setStatus('info.connection', true);
    }

    private warnOnce(message: string): void {
        if (this.warned.has(message)) {
            this.log.debug(message);
        } else {
            this.warned.add(message);
            this.log.warn(message);
        }
    }

    /**
     * Runs `work`; false when it failed and the previous values stay. An outage or rejected credentials
     * propagate; being refused (403) costs only this update.
     *
     * @param label what is updated, for the log
     * @param work the update
     */
    private async guarded(label: string, work: () => Promise<void>): Promise<boolean> {
        try {
            await work();
            return true;
        } catch (e) {
            if (isAuth(e) || isOutage(e)) {
                throw e;
            }
            this.warnOnce(`${label} not updated, previous values kept: ${errorText(e)}`);
            return false;
        }
    }

    private loadSubscription(api: Api): Promise<boolean> {
        return this.guarded('Subscription', async () => {
            const raw = await api.subscriptions();
            this.raw.subscriptions = raw;
            const sub = parseSubscriptions(raw);
            this.subscriptionLevel = sub.level;
            await this.write('info.subscriptionActive', sub.active);
            await this.write('info.subscriptionLevel', sub.level);
            await this.write('info.subscriptionExpires', sub.expires);
        });
    }

    private loadModels(api: Api): Promise<boolean> {
        return this.guarded('Appliance models', async () => {
            this.models = parseModels(await api.devices());
            await this.write('info.devices', this.models.join(', '));
        });
    }

    private loadArea(area: Area): Promise<boolean> {
        return this.guarded(CHANNELS[area], () => this.fetchArea(area));
    }

    private async fetchArea(area: Area): Promise<void> {
        const { api, settings } = this;
        if (!api || !settings || this.stopped) {
            return;
        }
        const latest = this.fetches.start(area);
        const current = (): boolean => !this.stopped && latest();
        const onDrop = (dropped: number): void =>
            this.log.debug(`${CHANNELS[area]}: ${dropped} entries beyond the first ${MAX_ENTRIES} left out.`);
        switch (area) {
            case 'shoppingList': {
                const raw = await api.shoppingList();
                this.raw.shoppingList = raw;
                await this.writeArea(area, shoppingValues(parseShopping(raw), onDrop), current);
                return;
            }
            case 'recipes': {
                const raw = await api.ownRecipes();
                this.raw.recipes = raw;
                const list = parseOwnRecipes(raw);
                if (current()) {
                    this.ownRecipes = new Map(list.map(r => [r.id, r]));
                }
                await this.writeArea(area, recipesValues(list, onDrop), current);
                return;
            }
            case 'calendar': {
                if (!settings.recipes) {
                    // Titles of own recipes in the week plan; without them they stay null.
                    await this.guarded('Own recipe titles', async () => {
                        this.ownRecipes = new Map(parseOwnRecipes(await api.ownRecipes()).map(r => [r.id, r]));
                    });
                }
                const today = localDay(Date.now());
                const weeks: DayPlan[][] = [];
                for (let i = 0; i <= settings.weeksAhead; i++) {
                    if (!current()) {
                        return;
                    }
                    const raw = await api.week(addDays(today, 7 * i));
                    if (i === 0) {
                        this.raw.week = raw;
                    }
                    weeks.push(parseWeek(raw, this.ownRecipes, onDrop));
                }
                await this.writeArea(area, calendarValues(mergeWeeks(weeks), today, onDrop), current);
                return;
            }
            case 'collections': {
                // Written only when every page of both lists was read.
                const lists: Record<CollectionKind, Collection[]> = { custom: [], managed: [] };
                const onPagesDrop = (dropped: number): void =>
                    this.log.debug(`${CHANNELS[area]}: ${dropped} pages beyond the first ${MAX_PAGES} left out.`);
                for (const [kind, key] of [
                    ['custom', 'customlists'],
                    ['managed', 'managedlists'],
                ] as const) {
                    for (let page = 0, pages = 1; page < pages; page++) {
                        if (!current()) {
                            return;
                        }
                        const raw = await api.collections(kind, page);
                        if (page === 0) {
                            this.raw[kind] = raw;
                        }
                        const result = parseCollections(raw, key, onDrop);
                        if (page === 0) {
                            // A later page without a page count must not end the loop early.
                            pages = pagesToRead(result, key, onPagesDrop);
                        }
                        lists[kind].push(...result.collections);
                    }
                }
                await this.writeArea(area, collectionsValues(lists, onDrop), current);
                return;
            }
        }
    }

    /**
     * Writes the values of one fetch as a whole, unless a newer fetch of the area has started.
     *
     * @param area area
     * @param values state values
     * @param current false when the values are outdated
     */
    private writeArea(area: Area, values: Values, current: () => boolean): Promise<void> {
        return this.areaWrites.run(async () => {
            if (!current()) {
                return;
            }
            for (const [key, val] of Object.entries(values)) {
                await this.write(`${area}.${key}`, val);
            }
        });
    }

    // ---- live state

    /**
     * Creates new appliances and starts the push channel when needed. Only rejected credentials
     * propagate: a failure of the live host says nothing about the lists. True when the appliance
     * list was read.
     *
     * @param api API client of the cycle
     */
    private async updateLive(api: Api): Promise<boolean> {
        let listed = false;
        try {
            const onDrop = (dropped: number): void => this.log.debug(`${dropped} appliances left out.`);
            for (const deviceId of cap(parseMonitored(await api.monitoredDevices()), onDrop)) {
                const id = applianceId(deviceId);
                if (id) {
                    if (this.admitAppliance(id, normalDeviceId(deviceId))) {
                        await this.liveWrites.run(() => this.ensureAppliance(id));
                    }
                } else {
                    this.log.debug('Ignored a monitored appliance with an unexpected ID.');
                }
            }
            listed = true;
        } catch (e) {
            if (isAuth(e)) {
                throw e;
            }
            this.reportPushProblem(e);
        }
        if (!this.push?.registered) {
            void this.startPush();
        } else if (listed && this.pushProblem) {
            this.pushProblem = false;
            this.log.info('Live cooking state available again.');
        }
        return listed;
    }

    /** Runs beside the poll cycle: the start stays pending for as long as Google is unreachable. */
    private async startPush(): Promise<void> {
        if (this.pushStarting) {
            const message =
                'Live cooking state not available: the Google push service cannot be reached. ' +
                'Outgoing TCP port 5228 to mtalk.google.com may be blocked.';
            if (this.pushBlocked) {
                this.log.debug(message);
            } else {
                this.pushBlocked = true;
                this.pushProblem = true;
                this.log.warn(message);
            }
            return;
        }
        this.pushStarting = true;
        try {
            const credentials = await this.readSecret('session.fcmCredentials');
            const seen = await this.readReceivedPushes();
            if (!this.stopped && this.api) {
                await this.push?.start(credentials, seen);
                if (this.push?.registered) {
                    this.pushBlocked = false;
                    // The registration is a call to Cookidoo, and the only one that counts without lists.
                    if (this.onlyLive) {
                        await this.reportSuccess();
                    }
                }
            }
        } catch (e) {
            if (this.stopped || !this.api) {
                return;
            }
            if (isAuth(e)) {
                await this.rejectCredentials(e);
            } else {
                this.reportPushProblem(e);
            }
        } finally {
            this.pushStarting = false;
        }
    }

    private reportPushProblem(error: unknown): void {
        const message = `Live cooking state not available: ${errorText(error)}. Next attempt with the next poll.`;
        if (this.stopped || this.pushProblem) {
            this.log.debug(message);
        } else {
            this.pushProblem = true;
            this.log.warn(message);
        }
    }

    private async registerPush(token: string): Promise<void> {
        const mobileAppId = await this.mobileAppId();
        // Otherwise the token could be registered after the unload removed it.
        if (this.stopped || !this.api) {
            throw new Error('adapter is stopping');
        }
        await this.api.registerToken(token, mobileAppId);
    }

    private onPush(data: unknown, payload: Record<string, unknown> | undefined): void {
        this.pushes.push(data);
        const state = payload ? decodeCookState(payload) : undefined;
        if (!state) {
            this.log.debug('Ignored a push without a usable appliance ID or cook state.');
            return;
        }
        if (this.liveWrites.size >= MAX_LIVE_WAITING) {
            this.log.debug('Ignored a push: too many live updates waiting.');
            return;
        }
        if (!this.admitAppliance(state.id, state.deviceId)) {
            return;
        }
        const receivedAt = Date.now();
        this.chainLive(async () => {
            await this.ensureAppliance(state.id);
            // Queues the write of the values, so lastUpdate is written after them.
            this.live?.apply(state);
            this.chainLive(() => this.write(`appliances.${state.id}.lastUpdate`, receivedAt));
        });
    }

    private chainLive(work: () => Promise<void>): void {
        this.liveWrites.run(work).catch((e: unknown) => this.warnOnce(`Live state not written: ${errorText(e)}`));
    }

    private async writeLive(id: string, values: Partial<LiveValues>): Promise<void> {
        for (const [key, val] of Object.entries(values)) {
            await this.write(`appliances.${id}.${key}`, val);
        }
    }

    /**
     * Marks cooking states of an earlier run as stale. Done for every stored appliance at the start, as
     * one that is offline is neither listed by Cookidoo nor sends a push.
     */
    private async endInterruptedCooking(): Promise<void> {
        for (const [id, state] of Object.entries(await this.getStatesAsync('appliances.*.status'))) {
            const values = restartValues(state?.val);
            const appliance = id.split('.').at(-2);
            if (appliance) {
                this.deviceIds.set(appliance, undefined);
            }
            if (values && appliance) {
                await this.writeLive(appliance, values);
            }
        }
    }

    // ---- commands

    private onStateChange(id: string, state: ioBroker.State | null | undefined): void {
        if (!state || state.ack || !id.startsWith(`${this.namespace}.`)) {
            return;
        }
        const stateId = id.slice(this.namespace.length + 1);
        const name = commandOfState(stateId);
        if (!name) {
            return;
        }
        const message = messageFromState(name, state.val);
        if ('error' in message) {
            this.log.warn(`Command ${name} failed: ${message.error}`);
            return;
        }
        this.submit(name, message.message, answer => {
            if (answer.ok) {
                // The results first: a confirmed query means they belong to it.
                const results = answer.recipes && this.write('search.results', JSON.stringify(answer.recipes));
                Promise.resolve(results)
                    .then(() => this.setStateAsync(stateId, state.val, true))
                    .catch((e: unknown) => this.log.debug(`${name} not acknowledged: ${errorText(e)}`));
            }
        });
    }

    /**
     * Validates and queues a command. A failure is logged here; `done` gets exactly one answer.
     *
     * @param name command
     * @param message untrusted message object
     * @param done receives the answer
     */
    private submit(name: CommandName, message: unknown, done: (answer: Answer) => void): void {
        const fail = (error: string): void => {
            this.log.warn(`Command ${name} failed: ${error}`);
            done({ ok: false, error });
        };
        if (!this.api || !this.settings) {
            return fail('not logged in to Cookidoo');
        }
        const area = areaOf(name);
        if (area && !this.settings[area]) {
            return fail('this area is switched off in the instance settings');
        }
        const parsed = parseCommand(name, message, localDay(Date.now()));
        if ('error' in parsed) {
            return fail(parsed.error);
        }
        const run = async (): Promise<void> => {
            // Read here: the credentials may have been rejected while the command waited.
            const { api } = this;
            if (!api) {
                return fail('not logged in to Cookidoo');
            }
            let result: CommandResult;
            try {
                result = await runCommand(parsed.command, { api, now: Date.now });
            } catch (e) {
                fail(this.stopped ? 'adapter is stopping, the command may have been carried out' : errorText(e));
                if (isAuth(e)) {
                    await this.rejectCredentials(e);
                }
                return;
            }
            done({ ok: true, ...result });
            if (!area) {
                return;
            }
            try {
                await this.loadArea(area);
            } catch (e) {
                if (isAuth(e)) {
                    await this.rejectCredentials(e);
                } else {
                    this.log.debug(`Refresh after ${name} failed: ${errorText(e)}`);
                }
            }
        };
        if (!this.queue.push(run, () => fail('adapter is stopping'))) {
            fail(this.stopped ? 'adapter is stopping' : 'too many commands waiting');
        }
    }

    private async onMessage(obj: ioBroker.Message): Promise<void> {
        if (!obj?.command) {
            return;
        }
        const reply = (answer: object): void => {
            if (obj.callback) {
                this.sendTo(obj.from, obj.command, answer, obj.callback);
            }
        };
        if (obj.command === 'diagnostics') {
            reply(await this.diagnostics());
        } else if (isCommand(obj.command)) {
            this.submit(obj.command, obj.message, reply);
        } else {
            reply({ ok: false, error: 'unknown command' });
        }
    }

    private async diagnostics(): Promise<{ result: string } | { error: string }> {
        if (!this.api || this.stopped) {
            return { error: text(this.lang, 'notConnected') };
        }
        try {
            await this.setForeignObjectNotExistsAsync(this.namespace, {
                type: 'meta',
                common: { name: 'Cookidoo files', type: 'meta.user' },
                native: {},
            });
            const content = buildDiagnostics({
                version: this.version ?? '',
                models: this.models,
                subscriptionLevel: this.subscriptionLevel,
                pushes: this.pushes.values(),
                lists: this.raw,
            });
            await this.writeFileAsync(this.namespace, 'diagnostics.json', content);
            return { result: text(this.lang, 'diagWritten', this.namespace) };
        } catch (e) {
            this.log.warn(`Diagnostics file not written: ${errorText(e)}`);
            return { error: text(this.lang, 'diagFailed', errorText(e)) };
        }
    }

    // ---- session states

    private async readSecret(id: string): Promise<unknown> {
        try {
            const state = await this.getStateAsync(id);
            return typeof state?.val === 'string' && state.val
                ? (JSON.parse(this.decrypt(state.val)) as unknown)
                : undefined;
        } catch {
            this.log.debug(`${id} unreadable, starting without it.`);
            return undefined;
        }
    }

    /**
     * Stores a secret encrypted; never rejects.
     *
     * @param id session state
     * @param json the secret
     */
    private async writeSecret(id: string, json: string): Promise<void> {
        try {
            await this.setStateAsync(id, this.encrypt(json), true);
        } catch (e) {
            this.log.warn(`${id} not saved: ${errorText(e)}`);
        }
    }

    /** IDs of the pushes received in earlier runs, untrusted. */
    private async readReceivedPushes(): Promise<unknown> {
        const state = await this.getStateAsync('session.receivedPushes');
        try {
            return typeof state?.val === 'string' && state.val ? (JSON.parse(state.val) as unknown) : undefined;
        } catch {
            this.log.debug('session.receivedPushes unreadable, starting without it.');
            return undefined;
        }
    }

    private async mobileAppId(): Promise<string> {
        const state = await this.getStateAsync('session.mobileAppId');
        if (typeof state?.val === 'string' && UUID.test(state.val)) {
            return state.val;
        }
        const id = randomUUID();
        await this.write('session.mobileAppId', id);
        return id;
    }
}

if (require.main !== module) {
    // Export the constructor in compact mode
    module.exports = (options: Partial<utils.AdapterOptions> | undefined) => new Cookidoo(options);
} else {
    // otherwise start the instance directly
    (() => new Cookidoo())();
}

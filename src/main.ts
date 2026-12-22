import { randomUUID } from 'node:crypto';
import * as utils from '@iobroker/adapter-core';
import { Api } from './lib/api';
import { Auth } from './lib/auth';
import {
    CommandQueue,
    addDays,
    areaOf,
    isCommand,
    localDay,
    messageFromState,
    parseCommand,
    runCommand,
    type CommandName,
} from './lib/commands';
import { normalizeConfig, type Settings } from './lib/config';
import { RingBuffer, buildDiagnostics } from './lib/diagnostics';
import { Http } from './lib/http';
import { LiveTracker, applianceId, decodeCookState, restartValues, type LiveValues } from './lib/live';
import {
    MAX_ENTRIES,
    calendarValues,
    cap,
    mergeWeeks,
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

const DAY_MS = 86_400_000;
/** Longest cleanup on unload; common.stopTimeout is 4 s. */
const UNLOAD_WAIT_MS = 3000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Answer = { ok: true; id?: string } | { ok: false; error: string };

class Cookidoo extends utils.Adapter {
    private settings: Settings | undefined;
    /** Undefined until the start is done, and again after Cookidoo rejected the credentials. */
    private api: Api | undefined;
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
    private readonly appliances = new Set<string>();
    private readonly pushes = new RingBuffer<unknown>(20);
    private readonly queue = new CommandQueue(20);
    private live: LiveTracker | undefined;
    private push: PushChannel | undefined;
    private pushStarting = false;
    private pushProblem = false;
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
        await this.setStateAsync('info.connection', false, true);
        const { settings, problems, warnings } = normalizeConfig(this.config);
        warnings.forEach(w => this.log.warn(w));
        if (!settings) {
            problems.forEach(p => this.log.error(p));
            return;
        }
        this.settings = settings;
        this.lang = languageOf((await this.getForeignObjectAsync('system.config'))?.common.language);
        await this.createObjects(settings);

        const http = new Http();
        const auth = new Auth(http, { email: settings.email, password: settings.password, locale: settings.locale });
        // writeSecret logs its own errors; Auth would swallow them.
        auth.onTokens = tokens =>
            void this.writeSecret(
                'session.refreshToken',
                JSON.stringify({ email: settings.email, token: tokens.refreshToken }),
            );
        const stored = await this.readSecret('session.refreshToken');
        if (isRecord(stored) && stored.email === settings.email && typeof stored.token === 'string') {
            auth.restore(stored.token);
        }

        if (settings.live) {
            await this.setStateAsync('info.pushConnected', false, true);
            await this.endInterruptedCooking();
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
                onMessage: (data, payload) => this.onPush(data, payload),
                onConnected: connected => void this.setStatus('info.pushConnected', connected),
                log: this.log,
            });
        }
        this.api = new Api(http, auth, settings.locale);
        for (const area of AREAS) {
            if (settings[area]) {
                for (const def of AREA_STATES[area].filter(d => d.write)) {
                    await this.subscribeStatesAsync(def.id);
                }
            }
        }
        await this.cycle();
    }

    private onUnload(callback: () => void): void {
        this.stopped = true;
        this.clearTimeout(this.pollTimer);
        this.queue.stop();
        this.live?.stop();
        // Adapter timers do not start during unload; AbortSignal.timeout bounds the wait.
        const deadline = new Promise<void>(resolve =>
            AbortSignal.timeout(UNLOAD_WAIT_MS).addEventListener('abort', () => resolve()),
        );
        const cleanup = Promise.allSettled([
            this.push?.stop(true),
            this.setStatus('info.connection', false),
            this.settings?.live ? this.setStatus('info.pushConnected', false) : undefined,
        ]);
        void Promise.race([cleanup, deadline]).finally(callback);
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
            `${error.message}. Check email and password in the instance settings; the adapter stays idle until they change.`,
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

    // ---- objects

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
        await this.setObjectNotExistsAsync(`${prefix}${def.id}`, { type: 'state', common, native: {} });
    }

    private async createObjects(settings: Settings): Promise<void> {
        await this.setObjectNotExistsAsync('session', {
            type: 'channel',
            common: { name: CHANNELS.session },
            native: {},
        });
        for (const def of [...INFO_STATES, ...SESSION_STATES]) {
            await this.ensureState('', def);
        }
        for (const area of AREAS) {
            if (settings[area]) {
                await this.setObjectNotExistsAsync(area, {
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
            await this.setObjectNotExistsAsync('appliances', {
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
     * Deletes one object of this adapter (and what lies below it) when it exists.
     *
     * @param id area, `appliances` or `info.pushConnected`
     */
    private async removeOwn(id: string): Promise<void> {
        if (await this.getObjectAsync(id)) {
            await this.delObjectAsync(id, { recursive: true });
            this.log.info(`Removed ${id}: switched off in the instance settings.`);
        }
    }

    private async ensureAppliance(id: string): Promise<void> {
        if (this.appliances.has(id)) {
            return;
        }
        const name = this.models.length === 1 ? `Thermomix ${this.models[0]}` : 'Thermomix';
        await this.setObjectNotExistsAsync(`appliances.${id}`, { type: 'device', common: { name }, native: {} });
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
        try {
            if (!over() && Date.now() - this.accountAt >= DAY_MS) {
                const account = [await this.loadSubscription(api), !over() && (await this.loadModels(api))];
                results.push(...account);
                if (!account.includes(false)) {
                    this.accountAt = Date.now();
                }
            }
            for (const area of AREAS) {
                if (settings[area] && !over()) {
                    results.push(await this.loadArea(area));
                }
            }
            if (settings.live && !over()) {
                results.push(await this.ensurePush(api));
            }
            if (allFailed(results)) {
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
            const message = `${errorText(e)}. Next attempt in ${this.backoffMs / 60_000} min.`;
            if (!this.outage) {
                this.outage = true;
                this.log.warn(`Cookidoo not usable: ${message}`);
            } else {
                this.log.debug(`Cookidoo still not usable: ${message}`);
            }
            await this.setStatus('info.connection', false);
            return this.backoffMs;
        }
        if (over()) {
            return undefined;
        }
        // Without any request (all areas off, account still fresh) the last result stands.
        if (results.length) {
            this.backoffMs = undefined;
            if (this.outage) {
                this.outage = false;
                this.log.info('Cookidoo is usable again.');
            }
            await this.setStatus('info.connection', true);
        }
        return settings.pollMinutes * 60_000;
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
     * propagate.
     *
     * @param label what is updated, for the log
     * @param work the update
     */
    private async guarded(label: string, work: () => Promise<void>): Promise<boolean> {
        try {
            await work();
            return true;
        } catch (e) {
            if (isOutage(e) || isAuth(e)) {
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
            await this.setStateChangedAsync('info.subscriptionActive', sub.active, true);
            await this.setStateChangedAsync('info.subscriptionLevel', sub.level, true);
            await this.setStateChangedAsync('info.subscriptionExpires', sub.expires, true);
        });
    }

    private loadModels(api: Api): Promise<boolean> {
        return this.guarded('Appliance models', async () => {
            this.models = parseModels(await api.devices());
            await this.setStateChangedAsync('info.devices', this.models.join(', '), true);
        });
    }

    private loadArea(area: Area): Promise<boolean> {
        return this.guarded(CHANNELS[area], () => this.fetchArea(area));
    }

    private async fetchArea(area: Area): Promise<void> {
        const { api, settings } = this;
        if (!api || !settings) {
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
                const values: Values = {};
                for (const [kind, key] of [
                    ['custom', 'customlists'],
                    ['managed', 'managedlists'],
                ] as const) {
                    const all: Collection[] = [];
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
                            pages = result.totalPages;
                        }
                        all.push(...result.collections);
                    }
                    values[kind] = JSON.stringify(cap(all, onDrop));
                }
                await this.writeArea(area, values, current);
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
                await this.setStateChangedAsync(`${area}.${key}`, val, true);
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
    private async ensurePush(api: Api): Promise<boolean> {
        let listed = false;
        try {
            const onDrop = (dropped: number): void => this.log.debug(`${dropped} appliances left out.`);
            for (const deviceId of cap(parseMonitored(await api.monitoredDevices()), onDrop)) {
                const id = applianceId(deviceId);
                if (id) {
                    await this.liveWrites.run(() => this.ensureAppliance(id));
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
            this.log.debug('Still connecting to the Google push service (outgoing TCP port 5228).');
            return;
        }
        this.pushStarting = true;
        try {
            const credentials = await this.readSecret('session.fcmCredentials');
            if (!this.stopped && this.api) {
                await this.push?.start(credentials);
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
        this.chainLive(async () => {
            await this.ensureAppliance(state.id);
            this.live?.apply(state);
            await this.setStateAsync(`appliances.${state.id}.lastUpdate`, Date.now(), true);
        });
    }

    private chainLive(work: () => Promise<void>): void {
        this.liveWrites.run(work).catch((e: unknown) => this.warnOnce(`Live state not written: ${errorText(e)}`));
    }

    private async writeLive(id: string, values: Partial<LiveValues>): Promise<void> {
        for (const [key, val] of Object.entries(values)) {
            await this.setStateChangedAsync(`appliances.${id}.${key}`, val, true);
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
        const name = id.slice(this.namespace.length + 1);
        if (!isCommand(name)) {
            return;
        }
        const message = messageFromState(name, state.val);
        if ('error' in message) {
            this.log.warn(`Command ${name} failed: ${message.error}`);
            return;
        }
        this.submit(name, message.message, answer => {
            if (answer.ok) {
                this.setStateAsync(name, state.val, true).catch((e: unknown) =>
                    this.log.debug(`${name} not acknowledged: ${errorText(e)}`),
                );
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
        if (!this.settings[area]) {
            return fail('this area is switched off in the instance settings');
        }
        const parsed = parseCommand(name, message, localDay(Date.now()));
        if ('error' in parsed) {
            return fail(parsed.error);
        }
        const queued = this.queue.push(async () => {
            // Read here: the credentials may have been rejected while the command waited.
            const { api } = this;
            if (!api) {
                return fail('not logged in to Cookidoo');
            }
            let id: string | undefined;
            try {
                ({ id } = await runCommand(parsed.command, { api, now: Date.now }));
            } catch (e) {
                fail(errorText(e));
                if (isAuth(e)) {
                    await this.rejectCredentials(e);
                }
                return;
            }
            done(id ? { ok: true, id } : { ok: true });
            try {
                await this.loadArea(area);
            } catch (e) {
                if (isAuth(e)) {
                    await this.rejectCredentials(e);
                } else {
                    this.log.debug(`Refresh after ${name} failed: ${errorText(e)}`);
                }
            }
        });
        if (!queued) {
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
        if (!this.api) {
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

    private async mobileAppId(): Promise<string> {
        const state = await this.getStateAsync('session.mobileAppId');
        if (typeof state?.val === 'string' && UUID.test(state.val)) {
            return state.val;
        }
        const id = randomUUID();
        await this.setStateAsync('session.mobileAppId', id, true);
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

import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { mock } from 'node:test';
import { RELS } from '../src/lib/api';
import { CIAM } from '../src/lib/auth';
import * as push from '../src/lib/push';
import type { PushClient } from '../src/lib/push';
import { fakeFetch, fixture, type FakeReply, type Recorded, type Route } from './fakes';

const ORIGIN = 'https://cookidoo.de';
const IOT = 'https://iot-api.production-eu.cookidoo.vorwerk-digital.com';
const NAMESPACE = 'cookidoo.0';

/** A valid configuration with everything switched on. */
export const NATIVE = {
    email: 'test@example.com',
    password: 'secret',
    locale: 'de/de-DE',
    live: true,
    shoppingList: true,
    calendar: true,
    recipes: true,
    collections: true,
    pollMinutes: 10,
    weeksAhead: 1,
    staples: '',
};

/** Objects and states that survive a restart of the adapter. */
export class Database {
    /** States by full ID. */
    public readonly states = new Map<string, { val: unknown; ack: boolean }>();
    /** Objects by full ID. */
    public readonly objects = new Map<string, { type: string; common?: Record<string, unknown> }>();
}

let nextStart: { native: object; db: Database; undeletable: string[] };

/** The part of the ioBroker adapter class main.ts uses, in memory. */
class StubAdapter extends EventEmitter {
    public readonly namespace = NAMESPACE;
    public readonly version = '0.0.0';
    public readonly config = nextStart.native;
    public readonly db = nextStart.db;
    public readonly logs: string[] = [];
    public readonly writes: [string, unknown][] = [];
    public readonly answers: Record<string, unknown>[] = [];
    public readonly subscribed: string[] = [];
    public readonly files: Record<string, string> = {};
    /** Objects with common.dontDelete. */
    public readonly undeletable = nextStart.undeletable;
    public stopping = false;
    public readonly log = Object.fromEntries(
        ['debug', 'info', 'warn', 'error'].map(level => [level, (m: string) => this.logs.push(`${level}: ${m}`)]),
    );

    private id(id: string): string {
        return id.startsWith(`${NAMESPACE}.`) ? id : `${NAMESPACE}.${id}`;
    }
    public async setStateAsync(id: string, val: unknown, ack: boolean): Promise<void> {
        await Promise.resolve();
        if (!this.db.objects.has(this.id(id))) {
            throw new Error(`state ${id} has no object`);
        }
        this.db.states.set(this.id(id), { val, ack });
        this.writes.push([this.id(id).slice(NAMESPACE.length + 1), val]);
    }
    public async setStateChangedAsync(id: string, val: unknown, ack: boolean): Promise<void> {
        const old = await this.getStateAsync(id);
        if (!old || old.val !== val || old.ack !== ack) {
            await this.setStateAsync(id, val, ack);
        }
    }
    public async getStateAsync(id: string): Promise<{ val: unknown; ack: boolean } | null> {
        await Promise.resolve();
        return this.db.states.get(this.id(id)) ?? null;
    }
    public async getStatesAsync(pattern: string): Promise<Record<string, unknown>> {
        await Promise.resolve();
        const regex = new RegExp(`^${this.id(pattern).replaceAll('.', '\\.').replaceAll('*', '.*')}$`);
        return Object.fromEntries([...this.db.states].filter(([id]) => regex.test(id)));
    }
    public async getObjectAsync(id: string): Promise<unknown> {
        await Promise.resolve();
        return this.db.objects.get(this.id(id));
    }
    public getForeignObjectAsync(): Promise<unknown> {
        return Promise.resolve({ common: { language: 'de' } });
    }
    public async setObjectNotExistsAsync(id: string, object: { type: string }): Promise<void> {
        await Promise.resolve();
        if (!this.db.objects.has(this.id(id))) {
            this.db.objects.set(this.id(id), object);
            this.writes.push([`object ${id}`, object.type]);
        }
    }
    public getAdapterObjectsAsync(): Promise<Record<string, unknown>> {
        return Promise.resolve(Object.fromEntries(this.db.objects));
    }
    public setForeignObjectNotExistsAsync(): Promise<void> {
        return Promise.resolve();
    }
    public delObjectAsync(id: string): Promise<void> {
        for (const key of [...this.db.objects.keys()]) {
            const hit = key === this.id(id) || key.startsWith(`${this.id(id)}.`);
            if (hit && !this.undeletable.includes(key.slice(NAMESPACE.length + 1))) {
                this.db.objects.delete(key);
                this.db.states.delete(key);
            }
        }
        return Promise.resolve();
    }
    public subscribeStatesAsync(id: string): Promise<void> {
        this.subscribed.push(id);
        return Promise.resolve();
    }
    public encrypt(text: string): string {
        return Buffer.from(text).toString('hex');
    }
    public decrypt(text: string): string {
        return Buffer.from(text, 'hex').toString();
    }
    public setTimeout(callback: () => void, ms: number): unknown {
        if (this.stopping) {
            this.logs.push('warn: setTimeout called, but adapter is shutting down');
            return undefined;
        }
        return setTimeout(callback, ms);
    }
    public clearTimeout(handle: NodeJS.Timeout | undefined): void {
        clearTimeout(handle);
    }
    public writeFileAsync(_id: string, name: string, data: string): Promise<void> {
        this.files[name] = data;
        return Promise.resolve();
    }
    public sendTo(_to: string, _command: string, answer: Record<string, unknown>): void {
        this.answers.push(answer);
    }
}

// main.ts loads the stub instead of adapter-core, which needs an installed js-controller.
const load = createRequire(__filename);
const core = load.resolve('@iobroker/adapter-core');
load.cache[core] = { id: core, filename: core, loaded: true, exports: { Adapter: StubAdapter } } as NodeModule;
const createAdapter = load('../src/main') as () => StubAdapter;

/** Login redirect of refused credentials. */
export const REFUSED: FakeReply = {
    status: 302,
    headers: { location: 'https://eu.login.vorwerk.com/ciam/login?error=1' },
};

function cookidoo(): Route {
    let state = '';
    let tokens = 0;
    const shopping = fixture('shopping.json') as { additionalItems: object[] };
    const reads: [RegExp, () => unknown][] = [
        [/^\/shopping\/de-DE$/, () => shopping],
        [/^\/planning\/de-DE\/api\/my-week\/\d{4}-\d{2}-\d{2}$/, () => fixture('week.json')],
        [/^\/created-recipes\/de-DE$/, () => fixture('own-recipes.json')],
        [/^\/organize\/de-DE\/api\/custom-list$/, () => fixture('custom-collections.json')],
        [/^\/organize\/de-DE\/api\/managed-list$/, () => fixture('managed-collections.json')],
        [/^\/search\/de-DE$/, () => fixture('search.json')],
        [/^\/ownership\/subscriptions$/, () => fixture('subscriptions.json')],
        [/^\/customer-devices\/api\/my-devices\/versions$/, () => fixture('devices.json')],
        [/^\/devices$/, () => fixture('monitored.json')],
    ];
    return (req): FakeReply | undefined => {
        const url = new URL(req.url);
        const service = url.pathname.slice(1, -'/.well-known/home'.length);
        switch (url.origin + url.pathname) {
            case `${CIAM}/.well-known/openid-configuration`:
                return {
                    body: {
                        authorization_endpoint: `${CIAM}/authz-srv/authz`,
                        token_endpoint: `${CIAM}/token-srv/token`,
                    },
                };
            case `${CIAM}/authz-srv/authz`:
                state = url.searchParams.get('state') ?? '';
                return { status: 302, headers: { location: 'https://eu.login.vorwerk.com/ciam/login?requestId=R' } };
            case 'https://eu.login.vorwerk.com/ciam/login':
                return { body: '<input type="hidden" name="requestId" value="R">' };
            case `${CIAM}/login-srv/login`:
                return {
                    status: 302,
                    headers: { location: `com.vorwerk.cookidoo://code-grant?code=CODE&state=${state}` },
                };
            case `${CIAM}/token-srv/token`:
                tokens++;
                return { body: { access_token: `A${tokens}`, refresh_token: `R${tokens}`, expires_in: 43_200 } };
            case `${ORIGIN}/.well-known/mobile-home`:
                return { body: { _links: { 'tmde2:rmi-config': { href: `${IOT}/` } } } };
            case `${IOT}/`:
                return {
                    body: {
                        _links: {
                            'rmi:devices': { href: `${IOT}/devices` },
                            'rmi:register-token': { href: `${IOT}/device-token` },
                            'rmi:unregister': { href: `${IOT}/device-token` },
                        },
                    },
                };
        }
        if (url.pathname.endsWith('/.well-known/home')) {
            const links = Object.entries(RELS)
                .filter(([, [name]]) => name === service)
                .map(([rel, [, template]]) => [rel, { href: `${ORIGIN}/${template}` }] as const);
            return { body: { _links: Object.fromEntries(links) } };
        }
        if (req.method === 'GET') {
            const hit = reads.find(([pattern]) => pattern.test(url.pathname));
            return hit ? { body: hit[1]() as object } : undefined;
        }
        if (url.pathname.endsWith('/additional-items/add')) {
            const { itemsValue } = JSON.parse(req.body) as { itemsValue: string[] };
            itemsValue.forEach(name => shopping.additionalItems.push({ id: `ADDED-${name}`, name, isOwned: false }));
        }
        return { body: {} };
    };
}

/** Lets all pending asynchronous work run; timers stay where they are. */
export async function settle(): Promise<void> {
    for (let i = 0; i < 200; i++) {
        await new Promise(resolve => setImmediate(resolve));
    }
}

function aborted(signal: AbortSignal | null | undefined): Promise<never> {
    return new Promise((_resolve, reject) => {
        const abort = (): void => reject(signal?.reason as Error);
        if (signal?.aborted) {
            abort();
        }
        signal?.addEventListener('abort', abort);
    });
}

/** A held request; see `Harness.hold`. */
export interface Hold {
    /** Answers the held request as usual. */
    release(): void;
}

/** One run of the adapter against a fake Cookidoo and a fake FCM client. */
export class Harness {
    /** The running adapter. */
    public adapter!: StubAdapter;
    /** All requests that were sent. */
    public requests: Recorded[] = [];
    /** Answers before the fake Cookidoo does; undefined passes the request on. */
    public intercept: Route = () => undefined;
    /** Handlers and state of every FCM client that was created. */
    public readonly clients: {
        message: (e: { message: unknown; persistentId: string }) => void;
        events: Record<string, () => void>;
        destroyed: boolean;
        /** Ends a pending connection attempt with a login at Google. */
        connect: () => void;
        /** Message IDs the client was created with. */
        seen: string[];
        /** The client gives up reconnecting. */
        fail: (error: unknown) => void;
    }[] = [];
    /** False: the connection to Google stays pending. */
    public google = true;
    /** Objects that a deletion leaves in place. */
    public undeletable: string[] = [];
    /** How often the unload callback was called. */
    public unloaded = 0;

    /**
     * @param native changes to NATIVE
     * @param db database of an earlier run
     */
    public constructor(
        private readonly native: Partial<Record<keyof typeof NATIVE, unknown>> = {},
        public readonly db = new Database(),
    ) {
        mock.reset();
        mock.timers.reset();
        mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.parse('2026-12-22T10:00:00Z') });
        db.objects.set(`${NAMESPACE}.info.connection`, { type: 'state' });
        const server = cookidoo();
        const fake = fakeFetch(async req => (await this.intercept(req)) ?? (await server(req)) ?? { status: 404 });
        this.requests = fake.requests;
        mock.method(globalThis, 'fetch', (url: string, init: RequestInit) =>
            init.signal?.aborted ? aborted(init.signal) : Promise.race([fake.fetch(url, init), aborted(init.signal)]),
        );
        mock.method(AbortSignal, 'timeout', (ms: number) => {
            const controller = new AbortController();
            setTimeout(() => controller.abort(new DOMException('timeout', 'TimeoutError')), ms);
            return controller.signal;
        });
        mock.method(push, 'defaultFactory', (_credentials: unknown, fail: (error: unknown) => void, seen: string[]) =>
            this.client(fail, seen),
        );
    }

    private client(fail: (error: unknown) => void, seen: string[]): PushClient {
        const events: Record<string, () => void> = {};
        const client = {
            message: (): void => undefined,
            events,
            destroyed: false,
            connect: (): void => undefined,
            seen,
            fail,
        };
        this.clients.push(client);
        return {
            fcmToken: 'FCM-TOKEN',
            onNotification: listener => (client.message = listener as typeof client.message),
            onCredentialsChanged: () => undefined,
            on: (event, listener) => (events[event] = listener),
            connect: () => {
                if (!this.google) {
                    return new Promise(resolve => {
                        client.connect = () => {
                            events.ON_CONNECT();
                            resolve();
                        };
                    });
                }
                events.ON_CONNECT();
                return Promise.resolve();
            },
            destroy: () => (client.destroyed = true),
        };
    }

    /**
     * Creates the adapter and raises `ready`.
     *
     * @param wait false: return before any asynchronous work ran
     */
    public async start(wait = true): Promise<this> {
        nextStart = { native: { ...NATIVE, ...this.native }, db: this.db, undeletable: this.undeletable };
        this.adapter = createAdapter();
        this.adapter.emit('ready');
        if (wait) {
            await settle();
        }
        return this;
    }

    /** Raises `unload` without waiting. */
    public unload(): void {
        this.adapter.stopping = true;
        this.adapter.emit('unload', () => this.unloaded++);
    }

    /** Raises `unload` and lets it finish. */
    public async stop(): Promise<void> {
        this.unload();
        await settle();
    }

    /**
     * Moves the time forward.
     *
     * @param ms milliseconds
     */
    public async advance(ms: number): Promise<void> {
        mock.timers.tick(ms);
        await settle();
    }

    /** Lets the access token expire without running any timer. */
    public expireToken(): void {
        mock.timers.setTime(Date.now() + 12 * 3_600_000);
    }

    /** The FCM client loses its connection to Google. */
    public disconnect(): void {
        this.clients.at(-1)?.events.ON_DISCONNECT();
    }

    /**
     * Holds the first request that matches; its answer is made when it is released.
     *
     * @param method HTTP method
     * @param part part of the URL
     * @param early true: make the answer now, so that it is outdated on release
     */
    public hold(method: string, part: string, early = false): Hold {
        const before = this.intercept;
        let release = (): void => undefined;
        const gate = new Promise<void>(resolve => (release = resolve));
        let used = false;
        this.intercept = async req => {
            if (used || req.method !== method || !req.url.includes(part)) {
                return before(req) as FakeReply;
            }
            used = true;
            const now = early ? { body: structuredClone(fixture('shopping.json')) as object } : undefined;
            await gate;
            return now as FakeReply;
        };
        return { release };
    }

    /**
     * Sends a sendTo command; the answer lands in `answers`.
     *
     * @param command command name
     * @param message message object
     */
    public send(command: string, message: unknown = {}): void {
        this.adapter.emit('message', { command, message, from: 'test', callback: { id: 1 } });
    }

    /**
     * Writes a state as a user (ack false) or a device (ack true) would.
     *
     * @param id state ID
     * @param val value
     * @param ack acknowledged
     */
    public write(id: string, val: unknown, ack = false): void {
        this.db.states.set(`${NAMESPACE}.${id}`, { val, ack });
        this.adapter.emit('stateChange', `${NAMESPACE}.${id}`, { val, ack });
    }

    /** Answers to sendTo commands. */
    public get answers(): Record<string, unknown>[] {
        return this.adapter.answers;
    }

    /**
     * Value of a state.
     *
     * @param id state ID
     */
    public val(id: string): unknown {
        return this.db.states.get(`${NAMESPACE}.${id}`)?.val;
    }

    /**
     * Number of requests sent.
     *
     * @param method HTTP method
     * @param part part of the URL
     */
    public count(method: string, part: string): number {
        return this.requests.filter(r => r.method === method && r.url.includes(part)).length;
    }

    /** Warnings and errors logged so far. */
    public get problems(): string[] {
        return this.adapter.logs.filter(l => /^(warn|error)/.test(l));
    }
}

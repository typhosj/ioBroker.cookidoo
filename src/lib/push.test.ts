import { expect } from 'chai';
import { EventEmitter } from 'node:events';
import { mock } from 'node:test';
import tls from 'node:tls';
import { PushReceiver } from '@eneris/push-receiver';
import libraryLog from '@eneris/push-receiver/dist/utils/logger';
import { fixture } from '../../test/fakes';
import {
    FIREBASE,
    PushChannel,
    decodePush,
    defaultFactory,
    isCredentials,
    type PushClient,
    type PushDeps,
} from './push';
import { CookidooError } from './util';

const CREDS = {
    gcm: { androidId: '1', securityToken: '2' },
    fcm: { token: 'FCM-1' },
    keys: { privateKey: 'k', authSecret: 's' },
    config: { projectId: 'cookidoo-app' },
};

const flush = async (): Promise<void> => {
    for (let i = 0; i < 20; i++) {
        await new Promise(resolve => setImmediate(resolve));
    }
};

// The error a promise rejects with; fails when it resolves.
const rejection = (promise: Promise<unknown>): Promise<Error> =>
    promise.then(
        () => {
            throw new Error('expected a rejection');
        },
        (e: unknown) => e as Error,
    );

/** Emits in the order of the real client: the credentials event comes before `fcmToken` changes. */
class FakeClient implements PushClient {
    public fcmToken = '';
    public destroyed = false;
    public connecting: () => Promise<void> = () => Promise.resolve();
    private notify: (e: { message: unknown; persistentId: string }) => void = () => undefined;
    private changed: (e: { newCredentials: unknown }) => void = () => undefined;
    private readonly events = new Map<string, () => void>();
    public constructor(
        public readonly credentials: unknown,
        public readonly fail: (error: unknown) => void,
        public readonly seen: string[] = [],
    ) {
        if (isCredentials(credentials)) {
            this.fcmToken = credentials.fcm.token;
        }
    }
    public onNotification(l: typeof this.notify): void {
        this.notify = l;
    }
    public onCredentialsChanged(l: typeof this.changed): void {
        this.changed = l;
    }
    public on(event: 'ON_CONNECT' | 'ON_DISCONNECT', l: () => void): void {
        this.events.set(event, l);
    }
    public async connect(): Promise<void> {
        await this.connecting();
        if (!isCredentials(this.credentials)) {
            this.rotate('FCM-1');
        }
        this.emit('ON_CONNECT');
    }
    public destroy(): void {
        this.destroyed = true;
    }
    public emit(event: 'ON_CONNECT' | 'ON_DISCONNECT'): void {
        this.events.get(event)?.();
    }
    public send(message: unknown, persistentId: string): void {
        this.notify({ message, persistentId });
    }
    public rotate(token: unknown): void {
        this.changed({ newCredentials: { ...CREDS, fcm: { token } } });
        this.fcmToken = token as string;
    }
}

function setup(
    overrides: Partial<PushDeps> = {},
    connecting?: () => Promise<void>,
): { channel: PushChannel; clients: FakeClient[]; log: string[]; debug: string[] } {
    const clients: FakeClient[] = [];
    const log: string[] = [];
    const debug: string[] = [];
    const channel = new PushChannel({
        factory: (credentials, fail, seen) => {
            const c = new FakeClient(credentials, fail, seen);
            c.connecting = connecting ?? c.connecting;
            clients.push(c);
            return c;
        },
        register: token => (log.push(`register ${token}`), Promise.resolve()),
        unregister: token => (log.push(`unregister ${token}`), Promise.resolve()),
        saveCredentials: json => log.push(`save ${(JSON.parse(json) as typeof CREDS).fcm.token}`),
        saveSeen: () => undefined,
        onMessage: (_data, payload) => log.push(`message ${payload ? String(payload.state) : 'none'}`),
        onConnected: connected => log.push(`connected ${connected}`),
        log: { debug: m => debug.push(m) },
        ...overrides,
    });
    return { channel, clients, log, debug };
}

const never = (): Promise<void> => new Promise(() => undefined);

describe('push', () => {
    it('decodes flat, nested and JSON-string payloads', () => {
        expect(decodePush(fixture('push-flat.json'))?.state).to.equal('RUNNING');
        expect(decodePush(fixture('push-nested.json'))?.state).to.equal('PAUSED');
        expect(decodePush(fixture('push-string.json'))?.state).to.equal('DONE');
        for (const bad of [
            { data: { remoteMonitoringInfo: '{broken' } },
            { data: { other: 1 } },
            { data: { cookingActivity: '[1]' } },
            { data: { cookingActivity: 'null' } },
            { data: null },
            { data: [] },
            {},
            [],
            null,
            undefined,
            'x',
        ]) {
            expect(decodePush(bad), JSON.stringify(bad)).to.equal(undefined);
        }
    });

    it('checks the shape of stored credentials', () => {
        expect(isCredentials(CREDS)).to.equal(true);
        for (const bad of [
            undefined,
            null,
            '{}',
            [],
            { gcm: {} },
            { ...CREDS, fcm: {} },
            { ...CREDS, fcm: { token: '' } },
            { ...CREDS, gcm: { androidId: 'x' } },
            { ...CREDS, keys: null },
            { ...CREDS, config: undefined },
            ...['', undefined, 5].flatMap(bad => [
                { ...CREDS, gcm: { ...CREDS.gcm, androidId: bad } },
                { ...CREDS, gcm: { ...CREDS.gcm, securityToken: bad } },
                { ...CREDS, fcm: { token: bad } },
                { ...CREDS, keys: { ...CREDS.keys, privateKey: bad } },
                { ...CREDS, keys: { ...CREDS.keys, authSecret: bad } },
            ]),
        ]) {
            expect(isCredentials(bad), JSON.stringify(bad)).to.equal(false);
        }
    });

    it('registers a new token, saves credentials and forwards messages once', async () => {
        const { channel, clients, log } = setup();
        await channel.start(undefined);
        expect(channel.registered).to.equal(true);
        expect(log).to.deep.equal(['save FCM-1', 'connected true', 'register FCM-1']);
        clients[0].send({ data: { deviceId: 'abc', state: 'RUNNING' } }, 'P1');
        clients[0].send({ data: { deviceId: 'abc', state: 'RUNNING' } }, 'P1');
        clients[0].send({ data: { unrelated: 'x' } }, 'P2');
        clients[0].send(null, 'P3');
        expect(log.slice(3)).to.deep.equal(['message RUNNING', 'message none', 'message none']);
    });

    it('remembers received messages over a restart', async () => {
        const saved: string[][] = [];
        const { channel, clients, log } = setup({ saveSeen: ids => saved.push(ids) });
        await channel.start(CREDS, ['old', 7, '', 'x'.repeat(201), null]);
        expect(clients[0].seen).to.deep.equal(['old']);
        clients[0].send(fixture('push-flat.json'), 'old');
        expect(log.filter(l => l.startsWith('message'))).to.have.length(0);
        clients[0].send(fixture('push-flat.json'), 'new');
        expect(log.filter(l => l.startsWith('message'))).to.have.length(1);
        expect(saved).to.deep.equal([['old', 'new']]);
        for (let i = 0; i < 100; i++) {
            clients[0].send(fixture('push-flat.json'), `n${i}`);
        }
        expect(saved.at(-1)).to.have.length(100);
        expect(saved.at(-1)).to.not.include('new');
        await channel.start(CREDS, ['ignored, this run knows more']);
        expect(clients[1].seen).to.deep.equal(saved.at(-1));
    });

    it('starts without stored message IDs when they are unusable', async () => {
        for (const seen of [undefined, null, 'x', { 0: 'a' }, []]) {
            const { channel, clients } = setup();
            await channel.start(CREDS, seen);
            expect(clients[0].seen).to.deep.equal([]);
        }
    });

    it('keeps the library off the console', () => {
        const calls = (['log', 'warn', 'error'] as const).map(level => mock.method(console, level, () => undefined));
        try {
            libraryLog.log('secret');
            libraryLog.warn('secret');
            libraryLog.error('secret');
            expect(calls.map(c => c.mock.callCount())).to.deep.equal([0, 0, 0]);
        } finally {
            calls.forEach(c => c.mock.restore());
        }
    });

    it('reuses stored credentials and re-registers a rotated token', async () => {
        const { channel, clients, log } = setup();
        await channel.start(CREDS);
        expect(clients[0].credentials).to.deep.equal(CREDS);
        clients[0].rotate('FCM-2');
        await flush();
        expect(log.slice(2)).to.deep.equal(['save FCM-2', 'register FCM-2', 'unregister FCM-1']);
        clients[0].rotate('FCM-2');
        clients[0].rotate(undefined);
        await flush();
        expect(log.slice(5)).to.deep.equal(['save FCM-2']);
        expect(channel.registered).to.equal(true);
    });

    it('unregisters on stop, even when Cookidoo refuses that, and reports the lost connection', async () => {
        const { channel, clients, log } = setup();
        await channel.start(CREDS);
        await channel.stop(true);
        expect(clients[0].destroyed).to.equal(true);
        expect(log.slice(-2)).to.deep.equal(['connected false', 'unregister FCM-1']);
        expect(channel.registered).to.equal(false);
        await channel.stop(true);
        expect(log.filter(l => l === 'connected false' || l.startsWith('unregister'))).to.have.length(2);

        const refusing = setup({ unregister: () => Promise.reject(new Error('HTTP 500')) });
        await refusing.channel.start(CREDS);
        await refusing.channel.stop(true);
        expect(refusing.debug.join()).to.contain('HTTP 500');
    });

    it('keeps the token on stop(false) and replaces the client on the next start', async () => {
        const { channel, clients, log } = setup();
        await channel.start(CREDS);
        await channel.stop(false);
        expect(log.at(-1)).to.equal('connected false');
        await channel.start(CREDS);
        await channel.start(CREDS);
        expect(clients.map(c => c.destroyed)).to.deep.equal([true, true, false]);
        expect(log.some(l => l.startsWith('unregister'))).to.equal(false);
    });

    it('stays unregistered after a failed connect and does not quote what Google answered', async () => {
        for (const [message, shown] of [
            ['Unexpected token <, "<html>secret" is not valid JSON', 'unexpected answer'],
            ["Cannot read properties of undefined (reading 'token')", 'unexpected answer'],
            ['Request to https://x.test/checkin failed after 4 attempts: 503 Down', '503 Down'],
        ]) {
            const { channel, clients } = setup({}, () => Promise.reject(new TypeError(message)));
            const error = await rejection(channel.start(CREDS));
            expect(error).to.not.be.instanceOf(TypeError);
            expect(error.message).to.contain(shown).and.not.contain('secret').and.not.contain('reading');
            expect(channel.registered).to.equal(false);
            expect(clients[0].destroyed).to.equal(true);
        }
    });

    it('puts the cause of a refused registration into the error and closes the client', async () => {
        const { channel, clients, log, debug } = setup({
            register: () => Promise.reject(new CookidooError('auth', 'POST /register: HTTP 401', 401)),
        });
        const error = await rejection(channel.start(CREDS));
        expect(error).to.be.instanceOf(CookidooError).and.include({ kind: 'auth', status: 401 });
        expect(error.message).to.contain('HTTP 401');
        expect(debug.join()).to.contain('HTTP 401');
        expect(channel.registered).to.equal(false);
        expect(clients[0].destroyed).to.equal(true);
        expect(log.at(-1)).to.equal('connected false');
    });

    it('goes on when the adapter fails to handle a message or to save the credentials', async () => {
        const fail = (): never => {
            throw new Error('SECRET');
        };
        const failAsync = (): Promise<void> => Promise.reject(new Error('SECRET'));
        for (const failing of [fail, failAsync]) {
            const { channel, clients, debug } = setup({ onMessage: failing, saveCredentials: failing });
            await channel.start(undefined);
            expect(channel.registered).to.equal(true);
            clients[0].send({ data: { deviceId: 'abc' } }, 'P1');
            await flush();
            expect(debug).to.have.length(2);
            expect(debug.join()).to.contain('credentials').and.contain('message').and.not.contain('SECRET');
        }
    });

    it('stops while connect() never resolves, with one client and nothing emitted afterwards', async () => {
        const { channel, clients, log } = setup({}, never);
        const first = rejection(channel.start(undefined));
        const second = rejection(channel.start(undefined));
        await flush();
        expect(clients).to.have.length(1);
        expect(channel.registered).to.equal(false);
        await channel.stop(true);
        expect((await first).message).to.contain('stopped');
        expect((await second).message).to.contain('stopped');
        expect(clients[0].destroyed).to.equal(true);
        expect(log).to.deep.equal(['connected false']);

        clients[0].emit('ON_CONNECT');
        clients[0].emit('ON_DISCONNECT');
        clients[0].rotate('FCM-9');
        clients[0].send({ data: { deviceId: 'abc' } }, 'P1');
        clients[0].fail(new Error('late'));
        await flush();
        expect(log).to.deep.equal(['connected false']);
    });

    it('starts again right after a stop without waiting for the old attempt', async () => {
        let attempts = 0;
        const { channel, clients } = setup({}, () => (attempts++ ? Promise.resolve() : never()));
        const first = rejection(channel.start(CREDS));
        const stopped = channel.stop(false);
        await channel.start(CREDS);
        await stopped;
        await first;
        expect(clients).to.have.length(2);
        expect(clients[1].destroyed).to.equal(false);
        expect(channel.registered).to.equal(true);
    });

    it('stops while the registration is pending and removes the token it was sending', async () => {
        let finish: () => void = () => undefined;
        const { channel, log } = setup({ register: () => new Promise(resolve => (finish = resolve)) });
        const start = rejection(channel.start(CREDS));
        await flush();
        await channel.stop(true);
        await start;
        finish();
        await flush();
        expect(channel.registered).to.equal(false);
        expect(log).to.deep.equal(['connected true', 'connected false', 'unregister FCM-1']);
    });

    it('gives up a client whose own reconnect failed, during and after the start', async () => {
        const pending = setup({}, never);
        const start = rejection(pending.channel.start(CREDS));
        pending.clients[0].fail(new Error('Request to https://x.test failed after 4 attempts: 500 Error'));
        expect((await start).message).to.contain('500 Error');
        expect(pending.clients[0].destroyed).to.equal(true);

        const { channel, clients, log } = setup();
        await channel.start(CREDS);
        clients[0].fail(new Error('x'));
        expect(channel.registered).to.equal(false);
        expect(clients[0].destroyed).to.equal(true);
        expect(log.at(-1)).to.equal('connected false');
    });
});

/** A socket that never touches the network. */
class FakeSocket extends EventEmitter {
    public static all: FakeSocket[] = [];
    public destroyed = false;
    public constructor() {
        super();
        FakeSocket.all.push(this);
    }
    public setKeepAlive(): void {}
    public connect(): void {}
    public write(): void {}
    public end(): void {}
    public destroy(): void {
        this.destroyed = true;
    }
}

describe('push with the real client class', () => {
    const STORED = {
        gcm: { androidId: '123', securityToken: '456', token: 'g', appId: 'a' },
        fcm: {
            token: 'FCM-REAL',
            installation: { token: 'i', createdAt: Date.now(), expiresIn: 6e8, refreshToken: 'r', fid: 'f' },
        },
        keys: { privateKey: 'k', publicKey: 'p', authSecret: 's' },
        config: { bundleId: 'receiver.push.com', projectId: FIREBASE.projectId, vapidKey: '' },
    };
    // MCS version, login response tag, length, id = "1"
    const LOGIN = Buffer.from([41, 3, 3, 10, 1, 49]);
    const realSocket = tls.TLSSocket;
    const realFetch = globalThis.fetch;
    let unhandled: unknown[] = [];
    let listeners: NodeJS.UnhandledRejectionListener[] = [];
    let answer: () => Promise<Response>;
    const collect = (reason: unknown): void => void unhandled.push(reason);
    // Smallest valid check-in answer: stats_ok = true.
    const checkedIn = (): Promise<Response> => Promise.resolve(new Response(new Uint8Array([8, 1])));

    beforeEach(() => {
        unhandled = [];
        FakeSocket.all = [];
        answer = checkedIn;
        listeners = process.listeners('unhandledRejection');
        process.removeAllListeners('unhandledRejection');
        process.on('unhandledRejection', collect);
        Object.assign(tls, { TLSSocket: FakeSocket });
        globalThis.fetch = () => answer();
        mock.timers.enable({ apis: ['setTimeout'] });
    });

    afterEach(() => {
        mock.timers.reset();
        globalThis.fetch = realFetch;
        Object.assign(tls, { TLSSocket: realSocket });
        process.removeAllListeners('unhandledRejection');
        listeners.forEach(l => process.on('unhandledRejection', l));
    });

    const advance = async (seconds: number): Promise<void> => {
        for (let i = 0; i < seconds; i++) {
            mock.timers.tick(1000);
            await flush();
        }
    };

    it('control: the unwrapped class raises an unhandled rejection', async () => {
        new PushReceiver({ firebase: FIREBASE }).destroy();
        await flush();
        expect(unhandled).to.have.length(1);
    });

    it('survives a blocked port, registers when it opens and stops cleanly', async () => {
        const { channel, log } = setup({ factory: defaultFactory });
        const start = channel.start(STORED);
        await flush();
        for (let i = 0; i < 3; i++) {
            expect(FakeSocket.all).to.have.length(i + 1);
            FakeSocket.all[i].emit('close');
            await advance(i + 1);
        }
        expect(channel.registered).to.equal(false);
        FakeSocket.all[3].emit('connect');
        FakeSocket.all[3].emit('data', LOGIN);
        await start;
        expect(channel.registered).to.equal(true);
        expect(log.at(-1)).to.equal('register FCM-REAL');
        await channel.stop(true);
        await advance(1200);
        expect(FakeSocket.all).to.have.length(4);
        expect(FakeSocket.all[3].destroyed).to.equal(true);
        expect(unhandled).to.deep.equal([]);
    });

    it('stops with a pending connection without an unhandled rejection or a late reconnect', async () => {
        const { channel } = setup({ factory: defaultFactory });
        const start = rejection(channel.start(STORED));
        await flush();
        FakeSocket.all[0].emit('close');
        await channel.stop(true);
        await start;
        await advance(30);
        expect(FakeSocket.all).to.have.length(1);
        expect(unhandled).to.deep.equal([]);
    });

    it('rejects the start when the reconnect of the library gets HTTP errors', async () => {
        const { channel, log } = setup({ factory: defaultFactory });
        const start = rejection(channel.start(STORED));
        await flush();
        answer = () => Promise.resolve(new Response('', { status: 503 }));
        FakeSocket.all[0].emit('close');
        await advance(40);
        expect((await start).message).to.contain('503');
        expect(channel.registered).to.equal(false);
        expect(log.at(-1)).to.equal('connected false');
        expect(unhandled).to.deep.equal([]);
    });

    it('becomes unregistered when a reconnect after the login gets HTTP errors', async () => {
        const { channel, log } = setup({ factory: defaultFactory });
        const start = channel.start(STORED);
        await flush();
        FakeSocket.all[0].emit('connect');
        FakeSocket.all[0].emit('data', LOGIN);
        await start;
        expect(channel.registered).to.equal(true);
        answer = () => Promise.resolve(new Response('', { status: 503 }));
        FakeSocket.all[0].emit('close');
        await advance(40);
        expect(channel.registered).to.equal(false);
        expect(log.slice(-2)).to.deep.equal(['connected false', 'connected false']);
        await advance(60);
        expect(FakeSocket.all).to.have.length(1);
        expect(unhandled).to.deep.equal([]);
    });

    it('goes on after a message the library cannot decrypt', async () => {
        const printed = mock.method(console, 'error', () => undefined);
        try {
            const { channel, log } = setup({ factory: defaultFactory });
            const start = channel.start(STORED);
            await flush();
            const [socket] = FakeSocket.all;
            socket.emit('connect');
            socket.emit('data', LOGIN);
            await start;
            const field = (tag: number, value: Buffer): Buffer =>
                Buffer.concat([Buffer.from([tag, value.length]), value]);
            const text = (tag: number, value: string): Buffer => field(tag, Buffer.from(value));
            // A header without the value the decryption needs.
            const header = (key: string): Buffer => field(0x3a, Buffer.concat([text(0x0a, key), text(0x12, 'x=1')]));
            const message = (id: string): Buffer =>
                field(
                    8,
                    Buffer.concat([
                        text(0x1a, 'from'),
                        text(0x2a, 'category'),
                        header('crypto-key'),
                        header('encryption'),
                        text(0x4a, id),
                    ]),
                );
            // The second one is read as well, so the connection is still in use.
            for (const id of ['P1', 'P2']) {
                expect(() => socket.emit('data', message(id))).to.not.throw();
            }
            expect(printed.mock.calls.map(c => String(c.arguments[0]))).to.deep.equal(
                Array(2).fill('Error: crypto-key header is missing dh parameter'),
            );
            expect(channel.registered).to.equal(true);
            expect(FakeSocket.all).to.have.length(1);
            expect(log.some(l => l.startsWith('message'))).to.equal(false);
            expect(unhandled).to.deep.equal([]);
            await channel.stop(false);
        } finally {
            printed.mock.restore();
        }
    });

    it('opens no socket when it was stopped during the check-in', async () => {
        let finish: () => void = () => undefined;
        answer = () => new Promise(resolve => (finish = () => void checkedIn().then(resolve)));
        const { channel } = setup({ factory: defaultFactory });
        const start = rejection(channel.start(STORED));
        await flush();
        await channel.stop(false);
        await start;
        finish();
        await flush();
        expect(FakeSocket.all).to.deep.equal([]);
        expect(unhandled).to.deep.equal([]);
    });
});

import { PushReceiver } from '@eneris/push-receiver';
import libraryLog from '@eneris/push-receiver/dist/utils/logger';
import { CookidooError, errorText, isRecord } from './util';

/** Public Firebase identifiers of the Cookidoo Android app (cookidoo-api const.py, thermomix-ha). */
export const FIREBASE = {
    projectId: 'cookidoo-app',
    appId: '1:447648593759:android:ebfbf2b01378844b',
    apiKey: 'AIzaSyCPyZm8EAdpVhWhNLFv3cOw_Kx4iNxR_E4',
    messagingSenderId: '447648593759',
};

// The library prints to the console, past the adapter log: among others a refresh URL with the installation ID and
// the start of a decrypted message. It only offers a switch for debug output, so its logger is silenced. Failures
// that matter here arrive as rejections and events.
libraryLog.log = libraryLog.warn = libraryLog.error = () => undefined;

const NESTED = ['cookingActivity', 'remoteMonitoringInfo'];
const SEEN_MAX = 100;
/** Longest message ID that is kept; real ones have about 40 characters. */
const SEEN_LENGTH = 200;

/**
 * The cook-state map of an FCM message: flat when it has `deviceId`, else nested under
 * `cookingActivity` / `remoteMonitoringInfo` as object or JSON text (cookidoo-api cook_state_payload).
 *
 * @param message untrusted message (`{ data }` or the data map itself)
 */
export function decodePush(message: unknown): Record<string, unknown> | undefined {
    const data = isRecord(message) ? (message.data ?? message) : undefined;
    if (!isRecord(data)) {
        return undefined;
    }
    if ('deviceId' in data) {
        return data;
    }
    for (const key of NESTED) {
        const value = data[key];
        if (isRecord(value)) {
            return value;
        }
        if (typeof value === 'string') {
            try {
                const parsed: unknown = JSON.parse(value);
                return isRecord(parsed) ? parsed : undefined;
            } catch {
                return undefined;
            }
        }
    }
    return undefined;
}

const isText = (v: unknown): boolean => typeof v === 'string' && v !== '';

/**
 * True for credentials in the shape the push-receiver library stores, with every field it needs to
 * log in and to decrypt. Anything else leads to a new registration.
 *
 * @param v untrusted value
 */
export function isCredentials(v: unknown): v is { fcm: { token: string } } {
    return (
        isRecord(v) &&
        isRecord(v.gcm) &&
        typeof v.gcm.androidId === 'string' &&
        /^\d+$/.test(v.gcm.androidId) &&
        isText(v.gcm.securityToken) &&
        isRecord(v.fcm) &&
        isText(v.fcm.token) &&
        isRecord(v.keys) &&
        isText(v.keys.privateKey) &&
        isText(v.keys.authSecret) &&
        isRecord(v.config)
    );
}

/** The part of the FCM client the channel uses. */
export interface PushClient {
    /** Current FCM token; not yet updated while `onCredentialsChanged` listeners run. */
    readonly fcmToken: string;
    /** Reports every decrypted message. */
    onNotification(listener: (e: { message: unknown; persistentId: string }) => void): unknown;
    /** Reports new credentials that have to be stored. */
    onCredentialsChanged(listener: (e: { newCredentials: unknown }) => void): unknown;
    /** Reports the state of the connection to Google. */
    on(event: 'ON_CONNECT' | 'ON_DISCONNECT', listener: () => void): unknown;
    /** Resolves after the login; stays pending while port 5228 is blocked. */
    connect(): Promise<void>;
    /** Closes the connection for good. */
    destroy(): void;
}

/**
 * Creates a client; `onFailed` reports that the client gave up reconnecting by itself, `seen` are the IDs of
 * messages that Google need not deliver again.
 */
type PushFactory = (credentials: unknown, onFailed: (error: unknown) => void, seen: string[]) => PushClient;

/**
 * The real client. The library reconnects through its own `connect` and `destroy` properties and
 * leaves their rejections unhandled, on which js-controller stops the adapter; both are wrapped here.
 * An exception while it handles a message, e.g. one that cannot be decrypted, is caught by the library itself.
 * Known limit: a frame from Google that is no valid protobuf throws in a socket callback of the library that
 * cannot be reached from here; js-controller then restarts the adapter.
 *
 * @param credentials stored credentials, or anything else for a new registration
 * @param onFailed called when a reconnect of the library failed for good
 * @param seen IDs of the messages received before
 */
export const defaultFactory: PushFactory = (credentials, onFailed, seen) => {
    const client = new PushReceiver({
        firebase: FIREBASE,
        credentials: isCredentials(credentials)
            ? (credentials as ConstructorParameters<typeof PushReceiver>[0]['credentials'])
            : undefined,
        persistentIds: [...seen],
    });
    let destroyed = false;
    const { connect, destroy } = client;
    const registerIfNeeded = client.registerIfNeeded.bind(client);
    client.destroy = () => {
        client.whenReady.catch(() => undefined);
        destroy();
    };
    // Used by the retries of the library only; the caller gets the unwrapped `connect`.
    client.connect = () => connect().catch(onFailed);
    // `destroy` does not end a check-in in progress, which would open a new connection afterwards.
    // Known limit: without network the library repeats that request every 10 s until Google answers.
    client.registerIfNeeded = async () => {
        const result = await registerIfNeeded();
        if (destroyed) {
            throw new Error('Client destroyed');
        }
        return result;
    };
    return {
        get fcmToken() {
            return client.fcmToken;
        },
        onNotification: listener => client.onNotification(listener),
        onCredentialsChanged: listener => client.onCredentialsChanged(listener),
        on: (event, listener) => client.on(event, listener),
        connect,
        destroy: () => {
            destroyed = true;
            client.destroy();
        },
    };
};

/** What the channel needs from the adapter. */
export interface PushDeps {
    /** Creates the FCM client. */
    factory: PushFactory;
    /** Registers an FCM token with Cookidoo. */
    register(token: string): Promise<void>;
    /** Removes an FCM token from Cookidoo. */
    unregister(token: string): Promise<void>;
    /** Stores the credentials (secret) for the next start. */
    saveCredentials(json: string): void;
    /** Stores the IDs of the last messages for the next start. */
    saveSeen(ids: string[]): void;
    /** Receives the raw data of a push and its cook-state map, if any. */
    onMessage(data: unknown, payload: Record<string, unknown> | undefined): void;
    /** Receives the state of the connection to Google. */
    onConnected(connected: boolean): void;
    /** Adapter log. */
    log: { debug(m: string): void };
}

/**
 * A log-safe reason for a failed connection. Other messages of the library may quote an answer of Google.
 *
 * @param error anything the library threw
 */
function connectError(error: unknown): Error {
    const text = errorText(error);
    const known = /^(Request to https:\/\/\S+ failed after |GCM register has failed$)/.test(text);
    return new Error(
        `push connection failed: ${known ? text.slice(0, 300) : 'unexpected answer of the Google push service'}`,
    );
}

/** One FCM client and the token registered with Cookidoo for it. */
export class PushChannel {
    private client: PushClient | undefined;
    /** Token that is, or is just being, registered with Cookidoo. */
    private token: string | undefined;
    private isRegistered = false;
    private seen: string[] = [];
    private starting: Promise<void> | undefined;
    /** Rejects the pending `start`. */
    private abort: (reason: unknown) => void = () => undefined;

    /** @param deps connections to the adapter */
    public constructor(private readonly deps: PushDeps) {}

    /** True while Cookidoo sends pushes to this client. */
    public get registered(): boolean {
        return this.isRegistered;
    }

    /**
     * Starts a fresh client (destroying an old one without unregistering) and registers its token.
     * May stay pending for as long as Google is unreachable; a call in that time joins the pending
     * start. Rejects when the connection or the registration failed, or on `stop`.
     *
     * @param credentials stored credentials, or anything else for a new registration
     * @param seen stored message IDs of the last run, untrusted
     */
    public start(credentials: unknown, seen?: unknown): Promise<void> {
        if (this.starting) {
            return this.starting;
        }
        if (!this.seen.length && Array.isArray(seen)) {
            this.seen = seen
                .filter((id): id is string => typeof id === 'string' && id !== '' && id.length <= SEEN_LENGTH)
                .slice(-SEEN_MAX);
        }
        const run = this.run(credentials).finally(() => {
            if (this.starting === run) {
                this.starting = undefined;
            }
        });
        this.starting = run;
        return run;
    }

    /**
     * Destroys the client; with `unregister` also removes the token from Cookidoo (best effort).
     *
     * @param unregister true on unload
     */
    public async stop(unregister: boolean): Promise<void> {
        const { token } = this;
        this.drop(new Error('push channel stopped'));
        if (unregister && token) {
            await this.unregister(token);
        }
    }

    private async run(credentials: unknown): Promise<void> {
        this.drop(new Error('push channel restarted'));
        const aborted = new Promise<never>((_resolve, reject) => {
            this.abort = reject;
        });
        aborted.catch(() => undefined);
        const client = this.deps.factory(
            credentials,
            error => {
                if (this.client === client) {
                    const reason = connectError(error);
                    this.deps.log.debug(reason.message);
                    this.drop(reason);
                }
            },
            this.seen,
        );
        this.client = client;
        this.listen(client);
        try {
            await Promise.race([aborted, this.open(client)]);
        } catch (e) {
            if (this.client === client) {
                this.drop(e);
            }
            throw e;
        }
    }

    private listen(client: PushClient): void {
        client.onCredentialsChanged(({ newCredentials }) => {
            if (this.client !== client || !isCredentials(newCredentials)) {
                return;
            }
            this.handOver('save the push credentials', () => this.deps.saveCredentials(JSON.stringify(newCredentials)));
            if (this.isRegistered) {
                // `client.fcmToken` still holds the old token here. A refusal is logged in `register`.
                this.register(client, newCredentials.fcm.token).catch(() => undefined);
            }
        });
        client.onNotification(({ message, persistentId }) => {
            if (this.client !== client || this.seen.includes(persistentId)) {
                return;
            }
            if (persistentId && persistentId.length <= SEEN_LENGTH) {
                this.seen = [...this.seen, persistentId].slice(-SEEN_MAX);
                // Google delivers a message again after a restart until it is told that it arrived.
                this.handOver('save the received message IDs', () => this.deps.saveSeen(this.seen));
            }
            this.handOver('handle a push message', () =>
                this.deps.onMessage(isRecord(message) ? message.data : undefined, decodePush(message)),
            );
        });
        for (const [event, connected] of [
            ['ON_CONNECT', true],
            ['ON_DISCONNECT', false],
        ] as const) {
            client.on(event, () => {
                if (this.client === client) {
                    this.handOver('report the push connection', () => this.deps.onConnected(connected));
                }
            });
        }
    }

    /**
     * Calls the adapter. The library would print an exception to the console, and a rejection would be
     * unhandled. Only the error class is logged, as the message may quote the payload.
     *
     * @param what action for the log
     * @param call the call, possibly asynchronous
     */
    private handOver(what: string, call: () => unknown): void {
        const report = (e: unknown): void =>
            this.deps.log.debug(`Failed to ${what}: ${e instanceof Error ? e.name : typeof e}`);
        try {
            Promise.resolve(call()).catch(report);
        } catch (e) {
            report(e);
        }
    }

    private async open(client: PushClient): Promise<void> {
        try {
            await client.connect();
        } catch (e) {
            throw connectError(e);
        }
        if (this.client === client) {
            await this.register(client, client.fcmToken);
        }
    }

    private async register(client: PushClient, token: string): Promise<void> {
        if (!token) {
            throw new Error('the Google push service returned no token');
        }
        if (this.isRegistered && token === this.token) {
            return;
        }
        const old = this.isRegistered ? this.token : undefined;
        this.token = token;
        try {
            await this.deps.register(token);
        } catch (e) {
            if (this.client === client) {
                this.isRegistered = false;
                this.token = undefined;
            }
            const message = `Cookidoo refused the push registration (${errorText(e)})`;
            this.deps.log.debug(message);
            throw e instanceof CookidooError ? new CookidooError(e.kind, message, e.status) : new Error(message);
        }
        if (this.client !== client) {
            return;
        }
        this.isRegistered = true;
        if (old) {
            await this.unregister(old);
        }
    }

    private async unregister(token: string): Promise<void> {
        await this.deps
            .unregister(token)
            .catch((e: unknown) => this.deps.log.debug(`Push token not unregistered: ${errorText(e)}`));
    }

    /**
     * Destroys the client, if any, and ends a pending `start`.
     *
     * @param reason error for the pending `start`
     */
    private drop(reason: unknown): void {
        const { client } = this;
        if (!client) {
            return;
        }
        // Cleared first: events the client raises from here on are ignored.
        this.client = undefined;
        this.token = undefined;
        this.isRegistered = false;
        this.starting = undefined;
        client.destroy();
        this.abort(reason);
        this.deps.onConnected(false);
    }
}

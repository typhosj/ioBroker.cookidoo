import type { LinkSocket } from '../lib/link';

/** Instance used by all tests. */
export const INSTANCE = 'cookidoo.0';

/** A LinkSocket that records what the widget does. */
export interface FakeSocket extends LinkSocket {
    /** Current subscriptions by state ID. */
    handlers: Map<string, Set<ioBroker.StateChangeHandler>>;
    /** Every sendTo call. */
    sent: Array<{ instance: string; command: string; data: unknown }>;
    /** Every setState call as [ID, value]. */
    written: Array<[string, string]>;
    /** Whether the adapter behind a written state confirms the value; by default it does. */
    confirms: (val: string) => boolean;
    /** Answers sendTo; by default `{ok: true}`. */
    answer: (command: string, data: unknown) => unknown;
    /** Sends a state change to the subscribers. */
    emit(id: string, val: ioBroker.StateValue): void;
    /** Drops the connection: emit() reaches no subscriber until reconnect(). */
    disconnect(): void;
    /** Connects again like socket-client: the subscriptions stay, no current value is sent. */
    reconnect(): void;
}

const stateOf = (val: ioBroker.StateValue): ioBroker.State => ({
    val,
    ack: true,
    ts: 1,
    lc: 1,
    from: 'system.adapter.cookidoo.0',
    q: 0,
});

/**
 * A socket like socket-client's: subscribeState() calls the handler once with the current value, never
 * synchronously. A state without a value has no object either.
 *
 * @param values State values by ID below the instance, added to an adapter that is online
 * @param native `native` of the instance object
 * @returns The socket
 */
export function fakeSocket(values: Record<string, ioBroker.StateValue> = {}, native: unknown = {}): FakeSocket {
    const states = new Map<string, ioBroker.State>([
        [`system.adapter.${INSTANCE}.alive`, stateOf(true)],
        [`${INSTANCE}.info.connection`, stateOf(true)],
        ...Object.entries(values).map(([id, val]): [string, ioBroker.State] => [`${INSTANCE}.${id}`, stateOf(val)]),
    ]);
    const handlers: FakeSocket['handlers'] = new Map();
    const connection = new Set<(connected: boolean) => void>();
    let online = true;
    const socket: FakeSocket = {
        handlers,
        sent: [],
        written: [],
        confirms: () => true,
        setState: (id, val) => {
            socket.written.push([id, val]);
            states.set(id, { ...stateOf(val), ack: socket.confirms(val) });
            return Promise.resolve();
        },
        answer: () => ({ ok: true }),
        registerConnectionHandler: handler => connection.add(handler),
        unregisterConnectionHandler: handler => connection.delete(handler),
        disconnect() {
            online = false;
            connection.forEach(handler => handler(false));
        },
        reconnect() {
            online = true;
            connection.forEach(handler => handler(true));
        },
        getObject: id =>
            Promise.resolve(
                id.startsWith('system.adapter.') ? { _id: id, native } : states.has(id) ? { _id: id } : null,
            ),
        getObjectView: (start, end) =>
            Promise.resolve(
                Object.fromEntries([...states.keys()].filter(id => id >= start && id <= end).map(id => [id, {}])),
            ),
        getState: id => Promise.resolve(states.get(id) ?? null),
        subscribeState: (id, cb) => {
            handlers.set(id, (handlers.get(id) ?? new Set()).add(cb));
            queueMicrotask(() => handlers.get(id)?.has(cb) && void cb(id, states.get(id) ?? null));
            return Promise.resolve();
        },
        unsubscribeState: (id, cb) => {
            if (cb) {
                handlers.get(id)?.delete(cb);
            }
        },
        sendTo: (instance, command, data) => {
            socket.sent.push({ instance, command, data });
            return Promise.resolve(socket.answer(command, data));
        },
        emit(id, val) {
            states.set(id, stateOf(val));
            if (online) {
                handlers.get(id)?.forEach(handler => void handler(id, states.get(id)));
            }
        },
    };
    return socket;
}

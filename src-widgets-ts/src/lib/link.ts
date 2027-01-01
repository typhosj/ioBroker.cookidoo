/** The part of the vis-2 socket the widgets use; `LegacyConnection` satisfies it. */
export interface LinkSocket {
    /** Reads one object. */
    getObject(id: string): Promise<unknown>;
    /** Reads the objects of one type in an ID range. */
    getObjectView(start: string, end: string, type: 'state'): Promise<Record<string, unknown>>;
    /** Reads one state. */
    getState(id: string): Promise<unknown>;
    /** Writes a state as a command, without confirmation. */
    setState(id: string, val: string): Promise<unknown>;
    /** Subscribes; calls the handler once with the current value, after another round trip. */
    subscribeState(id: string, cb: ioBroker.StateChangeHandler): Promise<void>;
    /** Drops one subscription. */
    unsubscribeState(id: string, cb?: ioBroker.StateChangeHandler): void;
    /** Sends a message to an instance. Never settles when the instance does not answer. */
    sendTo(instance: string, command: string, data: unknown): Promise<unknown>;
    /** Reports connects and disconnects; optional, a socket without it is used without. */
    registerConnectionHandler?(handler: (connected: boolean) => void): void;
    /** Drops a handler of registerConnectionHandler(). */
    unregisterConnectionHandler?(handler: (connected: boolean) => void): void;
}

const warn = (what: string, id: string, error: unknown): void =>
    console.warn(`cookidoo: cannot ${what} ${id}: ${String(error)}`);

/**
 * Subscribes states and reads them again after every reconnect. socket-client then renews the
 * subscriptions but sends no current value, so a change while the page was offline would be lost.
 *
 * @param socket vis-2 socket
 * @param ids State IDs, subscribed one by one: given an array, socket-client tells the server to
 *   drop the whole array on unsubscribe, also for other widgets that still need some of these IDs
 * @param handler Gets the current values, the changes and the values read after a reconnect
 * @returns Drops the subscriptions; answers that arrive later are ignored
 */
export function subscribeStates(
    socket: LinkSocket,
    ids: readonly string[],
    handler: ioBroker.StateChangeHandler,
): () => void {
    let closed = false;
    const deliver: ioBroker.StateChangeHandler = (id, state) => {
        if (!closed) {
            void handler(id, state);
        }
    };
    for (const id of ids) {
        socket.subscribeState(id, deliver).catch((error: unknown) => warn('subscribe', id, error));
    }
    const onConnection = (connected: boolean): void => {
        if (!connected || closed) {
            return;
        }
        for (const id of ids) {
            socket
                .getState(id)
                .then(state => deliver(id, state as ioBroker.State | null | undefined))
                .catch((error: unknown) => warn('read', id, error));
        }
    };
    socket.registerConnectionHandler?.(onConnection);
    return () => {
        closed = true;
        socket.unregisterConnectionHandler?.(onConnection);
        for (const id of ids) {
            socket.unsubscribeState(id, deliver);
        }
    };
}

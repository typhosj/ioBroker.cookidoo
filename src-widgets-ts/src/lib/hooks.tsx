import { useEffect, useMemo, useState } from 'react';

import { isRecord } from './data';
import { type LinkSocket, subscribeStates } from './link';
import { stapleTest } from './transfer';

/** What is known about a state: undefined until the first answer, null when it has no value. */
export type Known = ioBroker.State | null | undefined;

/**
 * Follows states.
 *
 * @param socket vis-2 socket
 * @param ids State IDs
 * @returns The states by ID
 */
export function useStates(socket: LinkSocket, ids: readonly string[]): Record<string, Known> {
    const [states, setStates] = useState<Record<string, Known>>({});
    const key = ids.join(' ');
    useEffect(() => {
        setStates({});
        return key
            ? subscribeStates(socket, key.split(' '), (id, state) =>
                  setStates(previous => ({ ...previous, [id]: state ?? null })),
              )
            : undefined;
    }, [socket, key]);
    return states;
}

/** Whether the adapter can work. */
export interface Link {
    /** Adapter running and logged in; undefined until known. */
    online: boolean | undefined;
    /** Counts the reconnects of the page, to try again what failed. */
    epoch: number;
}

/**
 * Follows whether the instance runs and is logged in.
 *
 * @param socket vis-2 socket
 * @param instance e.g. `cookidoo.0`
 * @returns The link
 */
export function useLink(socket: LinkSocket, instance: string): Link {
    const aliveId = `system.adapter.${instance}.alive`;
    const connectionId = `${instance}.info.connection`;
    const states = useStates(socket, [aliveId, connectionId]);
    const [connected, setConnected] = useState(true);
    const [epoch, setEpoch] = useState(0);
    useEffect(() => {
        const handler = (now: boolean): void => {
            setConnected(now);
            if (now) {
                setEpoch(previous => previous + 1);
            }
        };
        socket.registerConnectionHandler?.(handler);
        return () => socket.unregisterConnectionHandler?.(handler);
    }, [socket]);
    const alive = states[aliveId];
    const connection = states[connectionId];
    if (!connected) {
        return { online: false, epoch };
    }
    if (alive === undefined || connection === undefined) {
        return { online: undefined, epoch };
    }
    return { online: alive?.val === true && connection?.val === true, epoch };
}

/**
 * Whether the state of an area is missing, because the area is switched off in the instance.
 *
 * @param socket vis-2 socket
 * @param id State ID
 * @param state What useStates() knows about it
 * @returns True only when the object is known to be missing
 */
export function useMissing(socket: LinkSocket, id: string, state: Known): boolean {
    const [missing, setMissing] = useState(false);
    const empty = state === null;
    useEffect(() => {
        let closed = false;
        setMissing(false);
        if (empty) {
            socket.getObject(id).then(
                object => !closed && setMissing(!isRecord(object)),
                // Without the right to read objects nothing is known.
                () => undefined,
            );
        }
        return () => {
            closed = true;
        };
    }, [socket, id, empty]);
    return missing;
}

/**
 * What is usually at home, from the settings of the instance.
 *
 * @param socket vis-2 socket
 * @param instance e.g. `cookidoo.0`
 * @returns Whether the name of an ingredient is one of them
 */
export function useStaples(socket: LinkSocket, instance: string): (name: string) => boolean {
    const [staples, setStaples] = useState<unknown>('');
    useEffect(() => {
        let closed = false;
        socket.getObject(`system.adapter.${instance}`).then(
            object => !closed && setStaples(isRecord(object) && isRecord(object.native) ? object.native.staples : ''),
            // Without the right to read the instance nothing is set apart.
            () => undefined,
        );
        return () => {
            closed = true;
        };
    }, [socket, instance]);
    return useMemo(() => stapleTest(staples), [staples]);
}

/**
 * The current time, renewed regularly.
 *
 * @param ms Interval, 0 to stand still
 * @returns Epoch milliseconds
 */
export function useNow(ms: number): number {
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        if (!ms) {
            return undefined;
        }
        setNow(Date.now());
        const timer = window.setInterval(() => setNow(Date.now()), ms);
        return () => window.clearInterval(timer);
    }, [ms]);
    return now;
}

import fs from 'node:fs';
import path from 'node:path';
import type { FetchFn } from '../src/lib/http';
import type { Timers } from '../src/lib/util';

/** A request as the fake fetch saw it. */
export interface Recorded {
    /** Requested URL. */
    url: string;
    /** Upper-case HTTP method. */
    method: string;
    /** Request headers with lower-case names. */
    headers: Record<string, string>;
    /** Request body, empty if none. */
    body: string;
}

/** What a route answers. */
export interface FakeReply {
    /** HTTP status, default 200. */
    status?: number;
    /** Text, or an object sent as JSON. */
    body?: string | object;
    /** Response headers; an array repeats the header. */
    headers?: Record<string, string | string[]>;
}

/** Maps a request to a reply; undefined answers 404. */
export type Route = (req: Recorded) => FakeReply | Promise<FakeReply> | undefined;

/**
 * A Response-shaped object. Built by hand because the Response constructor may drop
 * set-cookie headers; Headers built directly keep them.
 *
 * @param reply status, body and headers
 */
export function response(reply: FakeReply): Response {
    const headers = new Headers();
    for (const [name, value] of Object.entries(reply.headers ?? {})) {
        for (const one of Array.isArray(value) ? value : [value]) {
            headers.append(name, one);
        }
    }
    const text = typeof reply.body === 'object' ? JSON.stringify(reply.body) : (reply.body ?? '');
    const fake: unknown = { status: reply.status ?? 200, headers, body: new Response(text).body };
    return fake as Response;
}

/**
 * A fetch that answers from `route` and records every request; unrouted requests answer 404.
 *
 * @param route maps a request to a reply
 */
export function fakeFetch(route: Route): { fetch: FetchFn; requests: Recorded[] } {
    const requests: Recorded[] = [];
    const fetch: FetchFn = async (url, init) => {
        const headers: Record<string, string> = {};
        new Headers(init.headers).forEach((value, name) => {
            headers[name] = value;
        });
        const body = init.body === undefined || init.body === null ? '' : String(init.body as string);
        const req: Recorded = { url, method: (init.method ?? 'GET').toUpperCase(), headers, body };
        requests.push(req);
        return response((await route(req)) ?? { status: 404 });
    };
    return { fetch, requests };
}

/** Manual clock for Timers users: `advance` runs due callbacks in time order. */
export class FakeClock implements Timers {
    /** Current fake time in ms. */
    public now = 1_766_300_000_000;
    private nextId = 1;
    private readonly pending = new Map<number, { at: number; callback: () => void }>();

    /**
     * Schedules a callback.
     *
     * @param callback runs when due
     * @param ms delay
     */
    public set(callback: () => void, ms: number): unknown {
        const id = this.nextId++;
        this.pending.set(id, { at: this.now + ms, callback });
        return id;
    }

    /**
     * Cancels a timer.
     *
     * @param handle value returned by `set`
     */
    public clear(handle: unknown): void {
        this.pending.delete(handle as number);
    }

    /**
     * Moves time forward and runs due callbacks.
     *
     * @param ms time to move forward
     */
    public advance(ms: number): void {
        const end = this.now + ms;
        for (;;) {
            const due = [...this.pending.entries()]
                .filter(([, t]) => t.at <= end)
                .sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
            if (!due) {
                break;
            }
            this.pending.delete(due[0]);
            this.now = due[1].at;
            due[1].callback();
        }
        this.now = end;
    }

    /** Number of pending timers. */
    public get count(): number {
        return this.pending.size;
    }
}

/**
 * Parsed content of `test/fixtures/<name>`.
 *
 * @param name file name
 */
export function fixture(name: string): unknown {
    return JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8'));
}

/** Timer functions, so helpers use the adapter's managed timers. */
export interface Timers {
    /** Schedules `callback` after `ms` and returns a handle for `clear`. */
    set(callback: () => void, ms: number): unknown;
    /** Cancels a timer started by `set`. */
    clear(handle: unknown): void;
}

/**
 * auth: Cookidoo rejected the credentials, stop until the settings change.
 * request: network error, timeout, HTTP error; retry with backoff.
 * parse: an answer in an unexpected form; keep the previous states.
 */
type ErrorKind = 'auth' | 'request' | 'parse';

/** An error whose message is safe to log: method, path and status only, never a body or token. */
export class CookidooError extends Error {
    /** True when login or endpoint discovery failed, so every other request would fail alike. */
    public cycleWide = false;

    /**
     * @param kind class of failure
     * @param message log-safe text
     * @param status HTTP status, if any
     */
    public constructor(
        public readonly kind: ErrorKind,
        message: string,
        public readonly status?: number,
    ) {
        super(message);
        this.name = 'CookidooError';
    }
}

/**
 * True for a plain object (not null, not an array).
 *
 * @param value untrusted value
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The value of a JSON answer, undefined for an empty one.
 *
 * @param text answer
 * @param what log-safe name of the answer for the error
 */
export function parseJson(text: string, what: string): unknown {
    if (!text.trim()) {
        return undefined;
    }
    try {
        return JSON.parse(text) as unknown;
    } catch {
        throw new CookidooError('parse', `${what}: answer is not JSON`);
    }
}

/** Default cut for strings taken from the API. */
export const MAX_TEXT = 500;

/**
 * A trimmed, non-empty string cut to `max` characters, or null.
 *
 * @param value untrusted value
 * @param max longest string kept
 */
export function str(value: unknown, max = MAX_TEXT): string | null {
    if (typeof value !== 'string') {
        return null;
    }
    const trimmed = value.trim();
    return trimmed ? trimmed.slice(0, max) : null;
}

/**
 * A finite number, or a plain decimal string such as "1500.0" as number; otherwise null.
 *
 * @param value untrusted value
 */
export function num(value: unknown): number | null {
    if (typeof value === 'number') {
        return Number.isFinite(value) ? value : null;
    }
    if (typeof value === 'string' && /^\s*-?\d+(\.\d+)?\s*$/.test(value)) {
        return Number(value.trim());
    }
    return null;
}

/**
 * Message of an error for logs.
 *
 * @param error anything thrown
 */
export function errorText(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/** Waits after an outage: 1, 2, 5, then 15 minutes. */
export const BACKOFF_STEPS_MS: readonly number[] = [60_000, 120_000, 300_000, 900_000];

/**
 * The next wait after `previousMs`; the first wait for anything not on the list.
 *
 * @param previousMs the wait used last, undefined after a success
 */
export function nextBackoff(previousMs?: number): number {
    const index = previousMs === undefined ? -1 : BACKOFF_STEPS_MS.indexOf(previousMs);
    return BACKOFF_STEPS_MS[Math.min(index + 1, BACKOFF_STEPS_MS.length - 1)];
}

/**
 * Marks a failure of login or endpoint discovery and returns it.
 *
 * @param error anything thrown
 */
export function markCycleWide(error: unknown): unknown {
    if (error instanceof CookidooError) {
        error.cycleWide = true;
    }
    return error;
}

/**
 * True when Cookidoo rejected the credentials: all work stops until the settings change.
 *
 * @param error anything thrown
 */
export function isAuth(error: unknown): error is CookidooError {
    return error instanceof CookidooError && error.kind === 'auth';
}

/**
 * True when an error means Cookidoo is not usable right now: polling pauses with backoff.
 * A parse error or another 4xx, also a 403, only costs one area its update, unless the login or the
 * endpoint discovery failed that way.
 *
 * @param error anything thrown
 */
export function isOutage(error: unknown): boolean {
    if (!(error instanceof CookidooError)) {
        return true;
    }
    if (error.cycleWide) {
        return error.kind !== 'auth';
    }
    const s = error.status;
    return error.kind === 'request' && (s === undefined || s >= 500 || s === 401 || s === 429);
}

/**
 * True when a poll cycle tried something and nothing worked, which counts as an outage.
 *
 * @param results success of each step of the cycle
 */
export function allFailed(results: readonly boolean[]): boolean {
    return results.length > 0 && !results.includes(true);
}

/** Tells a run that a newer one of the same key has started, so an older answer is not written last. */
export class Latest {
    private readonly runs = new Map<string, number>();

    /**
     * Starts a run; the returned function is true while no newer run of the key has started.
     *
     * @param key what is fetched
     */
    public start(key: string): () => boolean {
        const run = (this.runs.get(key) ?? 0) + 1;
        this.runs.set(key, run);
        return () => this.runs.get(key) === run;
    }
}

/** Runs asynchronous work one after another, in call order. */
export class Serial {
    private tail: Promise<unknown> = Promise.resolve();
    private open = 0;

    /** Work waiting or running. */
    public get size(): number {
        return this.open;
    }

    /**
     * Resolves or rejects with the result of `work`; a failure does not stop later work.
     *
     * @param work the work
     */
    public run<T>(work: () => Promise<T>): Promise<T> {
        this.open++;
        const result = this.tail.then(work).finally(() => this.open--);
        this.tail = result.catch(() => undefined);
        return result;
    }
}

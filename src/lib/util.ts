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
export type ErrorKind = 'auth' | 'request' | 'parse';

/** An error whose message is safe to log: method, path and status only, never a body or token. */
export class CookidooError extends Error {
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

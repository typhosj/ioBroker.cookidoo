import { applianceId } from './live';
import { isRecord } from './util';

const SENSITIVE = 'token|passw|secret|mail|auth|user|credential|cookie|session|account|private|jwt|api_?key';
const SENSITIVE_KEY = new RegExp(SENSITIVE, 'i');
/** `token=abc`, `"authorId":"x"` and the like inside a text, also with escaped quotes. */
const SENSITIVE_PAIR = new RegExp(`(?:${SENSITIVE})[\\w-]{0,20}[\\\\"']{0,8}\\s{0,3}[=:]\\s{0,3}\\S+`, 'gi');
const BEARER = /\b(?:bearer|basic)\s{1,3}\S+/gi;
const EMAIL = /[^\s@]{1,64}(?:@|%40)[^\s@]{1,255}/g;
/** Tokens, UUIDs, full appliance IDs, links. */
const OPAQUE = /[\w\-:.+/=~%]{32,}/g;
const DATE = /^\d{4}-\d\d-\d\dT[\d:.]+(?:Z|[+-]\d\d:?\d\d)$/;
const REDACTED = '(removed)';

const MAX_DEPTH = 8;
const MAX_STRING = 500;
const MAX_ENTRIES = 20;
/** Longest JSON text of one push. */
const MAX_PUSH = 10_000;
/** Longest JSON text of the structure of one list. */
const MAX_LIST = 20_000;

/**
 * A text without emails, tokens and IDs, cut to `MAX_STRING`.
 *
 * @param text untrusted text
 */
function scrub(text: string): string {
    return text
        .replace(EMAIL, REDACTED)
        .replace(BEARER, REDACTED)
        .replace(SENSITIVE_PAIR, REDACTED)
        .replace(OPAQUE, run => (DATE.test(run) || (run.length < 64 && !/\d/.test(run)) ? run : REDACTED))
        .slice(0, MAX_STRING);
}

/**
 * A key of a list; one that looks like data (an ID, a name with spaces, an email) is replaced.
 *
 * @param key untrusted key
 */
function structureKey(key: string): string {
    return /^[a-z_][a-z_:.-]{0,39}\d{0,2}$/i.test(key) ? key : '(key)';
}

/**
 * Keys and value types only; an array shows the structure of its first entry.
 *
 * @param v any JSON value
 * @param depth current depth
 */
export function structureOf(v: unknown, depth = 0): unknown {
    if (depth > MAX_DEPTH) {
        return '…';
    }
    if (Array.isArray(v)) {
        return v.length ? [structureOf(v[0], depth + 1)] : [];
    }
    if (isRecord(v)) {
        return Object.fromEntries(
            Object.entries(v).map(([k, value]) => [structureKey(k), structureOf(value, depth + 1)]),
        );
    }
    return v === null ? 'null' : typeof v;
}

/**
 * A push payload without secrets or personal keys; device IDs cut to 12 characters; nested JSON text decoded.
 *
 * @param v raw push data
 * @param depth current depth
 */
export function sanitizePush(v: unknown, depth = 0): unknown {
    if (depth > MAX_DEPTH) {
        return '…';
    }
    if (Array.isArray(v)) {
        return v.slice(0, MAX_ENTRIES).map(x => sanitizePush(x, depth + 1));
    }
    if (isRecord(v)) {
        return Object.fromEntries(
            Object.entries(v)
                .filter(([k]) => !SENSITIVE_KEY.test(k))
                .map(([k, value]) => [
                    scrub(k),
                    k === 'deviceId' ? (applianceId(value) ?? REDACTED) : sanitizePush(value, depth + 1),
                ]),
        );
    }
    if (typeof v === 'string') {
        if (/^\s*[{["]/.test(v)) {
            try {
                return sanitizePush(JSON.parse(v) as unknown, depth + 1);
            } catch {
                // plain text that starts like JSON
            }
        }
        return scrub(v);
    }
    return v;
}

/** The last `max` values. */
export class RingBuffer<T> {
    private items: T[] = [];

    /** @param max number of values kept */
    public constructor(private readonly max: number) {}

    /** @param v value to keep */
    public push(v: T): void {
        this.items = [...this.items, v].slice(-this.max);
    }

    /** Oldest first. */
    public values(): T[] {
        return [...this.items];
    }
}

/**
 * `v`, or a note when its JSON text is longer than `max`.
 *
 * @param v JSON value
 * @param max longest text
 */
function limited(v: unknown, max: number): unknown {
    return (JSON.stringify(v) ?? '').length > max ? '(too large)' : v;
}

/**
 * The diagnostics file: models, subscription level, sanitized pushes and the structure of every list.
 * Known limit: a push keeps its texts (recipe names, messages), so a plain name in them stays readable.
 *
 * @param input collected data
 * @param input.version adapter version
 * @param input.models appliance models
 * @param input.subscriptionLevel subscription level, if known
 * @param input.pushes raw push data, oldest first
 * @param input.lists raw API answers by name
 */
export function buildDiagnostics(input: {
    version: string;
    models: string[];
    subscriptionLevel: string | null;
    pushes: unknown[];
    lists: Record<string, unknown>;
}): string {
    return JSON.stringify(
        {
            version: input.version,
            models: input.models.slice(0, MAX_ENTRIES).map(scrub),
            subscriptionLevel: input.subscriptionLevel === null ? null : scrub(input.subscriptionLevel),
            pushes: input.pushes.slice(-MAX_ENTRIES).map(p => limited(sanitizePush(p), MAX_PUSH)),
            lists: Object.fromEntries(
                Object.entries(input.lists).map(([k, v]) => [k, limited(structureOf(v), MAX_LIST)]),
            ),
        },
        null,
        2,
    );
}

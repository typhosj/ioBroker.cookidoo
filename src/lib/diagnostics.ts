import { applianceId } from './live';
import { isRecord } from './util';

const LONG_WORD =
    /token|pwd|pass(?:w|c|phrase)|secret|mail|auth|user|credential|cookie|session|account|private|jwt|api[ _-]?key|android[ _-]?id|phone/i;
/** Only as a word of its own or of a camelCase name: "userPin", but not "pinned", "topping" or "hotplate". */
const SHORT_WORD =
    /(?:(?<![A-Za-z])(?:pin|otp|sid|Pin|Otp|Sid|PIN|OTP|SID)|(?<=[a-z\d])(?:Pin|Otp|Sid|PIN|OTP|SID))(?![a-z]|[A-Z]{2})/;
/** The value after a sensitive word: `token=abc`, `"authorId":"x"`, also with escaped quotes. */
const PAIR_VALUE = /[\w-]{0,20}[\\"']{0,8}\s{0,3}[=:]\s{0,3}(?:\\{0,8}"[^"\n]*|'[^'\n]*|\S+)/;
const LONG_PAIR = new RegExp(`(?:${LONG_WORD.source})${PAIR_VALUE.source}`, 'gi');
const SHORT_PAIR = new RegExp(SHORT_WORD.source + PAIR_VALUE.source, 'g');
/** These headers hold several values, so the rest of the line goes. */
const HEADER = /(?:cookie|authorization)[\w-]{0,20}[\\"']{0,8}\s{0,3}[=:].*/gi;
const BEARER = /\b(?:bearer|basic|aidlogin)\s{1,3}\S+/gi;
/** Numbers of nine and more digits, except the digits after a decimal point. */
const LONG_NUMBER = /(?<!\d\.?)\d{9,}/g;
const PHONE = /(?<![\w.:])(?:\+\d[\d ()/-]{6,20}\d|0[1-9]\d{1,4}[ /-]?\d[\d -]{4,20})/g;
const EMAIL = /[^\s@]{1,64}(?:@|%40)[^\s@]{1,255}/g;
/** Tokens, UUIDs, full appliance IDs, links. */
const OPAQUE = /[\w\-:.+/=~%]{32,}/g;
const DATE = /^\d{4}-\d\d-\d\dT[\d:.]+(?:Z|[+-]\d\d:?\d\d)$/;
/** Keys whose value may name what another entry holds. */
const LABEL_KEY = /^(?:name|key|field|label|header|param|parameter|property|attribute)$/i;
const REDACTED = '(removed)';

const MAX_DEPTH = 8;
const MAX_STRING = 500;
const MAX_ENTRIES = 20;
/** Longest JSON text of one push. */
const MAX_PUSH = 10_000;
/** Longest JSON text of the structure of one list. */
const MAX_LIST = 20_000;

/**
 * True for a key or text with a word that announces a secret or personal data.
 *
 * @param text key or text
 */
function isSensitive(text: string): boolean {
    return LONG_WORD.test(text) || SHORT_WORD.test(text);
}

/**
 * True for a value that names a secret next to it, such as `{ name: 'access_token', value: … }`.
 *
 * @param v untrusted value
 */
function isLabel(v: unknown): boolean {
    return typeof v === 'string' && v.length <= 40 && /^\s*\S+(?: \S+)?\s*$/.test(v) && isSensitive(v);
}

/**
 * True for epoch seconds or milliseconds of the years 2020 to 2039.
 * Known limit: a phone number or ID in one of these two ranges is taken for a time.
 *
 * @param n number
 */
function isEpoch(n: number): boolean {
    return [n, n / 1000].some(seconds => seconds >= 1_577_836_800 && seconds < 2_208_988_800);
}

/**
 * A text without emails, tokens and IDs, cut to `MAX_STRING`.
 *
 * @param text untrusted text
 */
function scrub(text: string): string {
    return text
        .replace(EMAIL, REDACTED)
        .replace(HEADER, REDACTED)
        .replace(BEARER, REDACTED)
        .replace(LONG_PAIR, REDACTED)
        .replace(SHORT_PAIR, REDACTED)
        .replace(OPAQUE, run => (DATE.test(run) || (run.length < 64 && !/\d/.test(run)) ? run : REDACTED))
        .replace(LONG_NUMBER, digits => (isEpoch(Number(digits)) ? digits : REDACTED))
        .replace(PHONE, REDACTED)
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
        if (v.some(isLabel)) {
            return REDACTED;
        }
        return v.slice(0, MAX_ENTRIES).map(x => sanitizePush(x, depth + 1));
    }
    if (isRecord(v)) {
        const entries = Object.entries(v);
        if (entries.some(([k, value]) => (entries.length <= 3 || LABEL_KEY.test(k)) && isLabel(value))) {
            return REDACTED;
        }
        return Object.fromEntries(
            entries
                .filter(([k]) => !isSensitive(k))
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
                // Cut or broken JSON: where a secret ends is unclear.
                if (isSensitive(v)) {
                    return REDACTED;
                }
            }
        }
        return scrub(v);
    }
    if (typeof v === 'number' && Math.abs(v) >= 1e8 && !isEpoch(v)) {
        return REDACTED;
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

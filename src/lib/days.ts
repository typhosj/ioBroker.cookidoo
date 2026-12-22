export const DAY_MS = 86_400_000;
/** YYYY-MM-DD */
export const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

const pad = (n: number): string => String(n).padStart(2, '0');

/**
 * Local calendar date YYYY-MM-DD.
 *
 * @param ms epoch milliseconds
 */
export function localDay(ms: number): string {
    const d = new Date(ms);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function utc(day: string): number | undefined {
    const m = DAY.exec(day);
    if (!m) {
        return undefined;
    }
    const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return new Date(ms).toISOString().slice(0, 10) === day ? ms : undefined;
}

/**
 * The date `days` after `day`.
 *
 * @param day YYYY-MM-DD
 * @param days whole days, may be negative
 */
export function addDays(day: string, days: number): string {
    return new Date((utc(day) ?? 0) + days * DAY_MS).toISOString().slice(0, 10);
}

/**
 * A real date within −30 … +365 days of today.
 *
 * @param value untrusted value
 * @param today YYYY-MM-DD
 */
export function parseDay(value: unknown, today: string): string | undefined {
    if (typeof value !== 'string') {
        return undefined;
    }
    const ms = utc(value);
    const base = utc(today);
    if (ms === undefined || base === undefined) {
        return undefined;
    }
    const diff = (ms - base) / DAY_MS;
    return diff >= -30 && diff <= 365 ? value : undefined;
}

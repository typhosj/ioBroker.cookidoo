import type { Ingredient } from './data';

const pad = (value: number): string => String(value).padStart(2, '0');

/**
 * The local calendar date.
 *
 * @param ms Epoch milliseconds
 * @returns YYYY-MM-DD
 */
export function localDay(ms: number): string {
    const date = new Date(ms);
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

// Calendar dates are counted in UTC, where every day has 24 hours.
const utc = (day: string): Date => new Date(`${day}T00:00:00Z`);

/**
 * The date some days later.
 *
 * @param day YYYY-MM-DD
 * @param days Whole days, may be negative
 * @returns YYYY-MM-DD
 */
export function addDays(day: string, days: number): string {
    return new Date(utc(day).getTime() + days * 86_400_000).toISOString().slice(0, 10);
}

/**
 * The Monday of the week.
 *
 * @param day YYYY-MM-DD
 * @returns YYYY-MM-DD
 */
export function monday(day: string): string {
    return addDays(day, -((utc(day).getUTCDay() + 6) % 7));
}

/**
 * A date for people, e.g. "Tue, 22 Dec".
 *
 * @param day YYYY-MM-DD
 * @param language vis-2 language
 * @returns The date
 */
export function dayLabel(day: string, language: string): string {
    return utc(day).toLocaleDateString(language, {
        weekday: 'short',
        day: 'numeric',
        month: 'short',
        timeZone: 'UTC',
    });
}

/**
 * A duration in hours and minutes, e.g. "1:30 h" or "45 min".
 *
 * @param seconds Seconds
 * @returns The duration, empty when unknown
 */
export function duration(seconds: number | null): string {
    if (seconds === null || seconds <= 0) {
        return '';
    }
    const minutes = Math.max(1, Math.round(seconds / 60));
    return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)}:${pad(minutes % 60)} h`;
}

/**
 * The time left, e.g. "4:05" or "1:04:05"; "0:00" once it is over.
 *
 * @param ms Milliseconds left
 * @returns The countdown
 */
export function countdown(ms: number): string {
    const total = Math.max(0, Math.ceil(ms / 1000));
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor(total / 60) % 60;
    return hours ? `${hours}:${pad(minutes)}:${pad(total % 60)}` : `${minutes}:${pad(total % 60)}`;
}

/**
 * Amount and unit, e.g. "25–30 g".
 *
 * @param line Ingredient or shopping item
 * @param line.quantity Amount
 * @param line.quantityTo Upper end of a range
 * @param line.unit Unit
 * @param language vis-2 language
 * @returns The text, empty without amount and unit
 */
export function amount(
    line: Pick<Ingredient, 'quantity' | 'unit'> & { quantityTo?: number | null },
    language: string,
): string {
    const numbers = [line.quantity, line.quantityTo ?? null]
        .filter(value => value !== null)
        .map(value => value.toLocaleString(language, { maximumFractionDigits: 2 }));
    return [numbers.join('–'), line.unit].filter(Boolean).join(' ');
}

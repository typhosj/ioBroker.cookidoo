import { LOCALES, type Locale } from './locales';
import { isRecord } from './util';

/** Validated instance settings. */
export interface Settings {
    /** Cookidoo account email. */
    email: string;
    /** Cookidoo account password. */
    password: string;
    /** Selected market. */
    locale: Locale;
    /** Read the live cooking state. */
    live: boolean;
    /** Read the shopping list. */
    shoppingList: boolean;
    /** Read the meal-plan calendar. */
    calendar: boolean;
    /** Read the recipe lists. */
    recipes: boolean;
    /** Read the collections. */
    collections: boolean;
    /** Minutes between polls, 1-60. */
    pollMinutes: number;
    /** Calendar weeks fetched ahead, 0-4. */
    weeksAhead: number;
}

export const POLL_MIN = 1;
export const POLL_MAX = 60;
export const POLL_DEFAULT = 10;
export const WEEKS_MAX = 4;
export const WEEKS_DEFAULT = 1;

/** The admin page checks the same; jsonConfig.test.ts compares the two. */
const EMAIL = /^[^@\s]+@[^@\s]+$/;

const AREA_KEYS = ['live', 'shoppingList', 'calendar', 'recipes', 'collections'] as const;

/**
 * The key a locale is stored under in native.locale, e.g. "de/de-DE".
 *
 * @param locale a bundled locale
 */
export function localeKey(locale: Locale): string {
    return `${locale.country}/${locale.language}`;
}

/**
 * The bundled locale stored under `key`.
 *
 * @param key untrusted native value
 */
export function findLocale(key: unknown): Locale | undefined {
    return typeof key === 'string' ? LOCALES.find(l => localeKey(l) === key) : undefined;
}

function wholeIn(
    value: unknown,
    min: number,
    max: number,
    fallback: number,
    label: string,
    warnings: string[],
): number {
    if (typeof value !== 'number' || !Number.isInteger(value)) {
        if (value !== undefined) {
            warnings.push(`${label} is not a whole number, using ${fallback}`);
        }
        return fallback;
    }
    if (value < min || value > max) {
        const clamped = Math.min(max, Math.max(min, value));
        warnings.push(`${label} ${value} is outside ${min}–${max}, using ${clamped}`);
        return clamped;
    }
    return value;
}

/**
 * Validates and clamps the native configuration. `problems` stop the adapter; `warnings` were
 * corrected and should be logged.
 *
 * @param native `this.config`, untrusted
 */
export function normalizeConfig(native: unknown): { settings?: Settings; problems: string[]; warnings: string[] } {
    const n = isRecord(native) ? native : {};
    const problems: string[] = [];
    const warnings: string[] = [];
    const email = typeof n.email === 'string' ? n.email.trim() : '';
    const password = typeof n.password === 'string' ? n.password : '';
    if (!EMAIL.test(email)) {
        problems.push('Enter the email address of your Cookidoo account in the instance settings.');
    }
    if (!password) {
        problems.push('Enter the password of your Cookidoo account in the instance settings.');
    }
    const locale = findLocale(n.locale);
    if (!locale) {
        problems.push('Select your Cookidoo country and language in the instance settings.');
    }
    const flags = {} as Record<(typeof AREA_KEYS)[number], boolean>;
    for (const key of AREA_KEYS) {
        const value = n[key];
        if (typeof value === 'boolean') {
            flags[key] = value;
        } else {
            flags[key] = true;
            warnings.push(`${key} is not true/false, using true`);
        }
    }
    const pollMinutes = wholeIn(n.pollMinutes, POLL_MIN, POLL_MAX, POLL_DEFAULT, 'Poll interval', warnings);
    const weeksAhead = wholeIn(n.weeksAhead, 0, WEEKS_MAX, WEEKS_DEFAULT, 'Weeks ahead', warnings);
    if (problems.length || !locale) {
        return { problems, warnings };
    }
    return { settings: { email, password, locale, ...flags, pollMinutes, weeksAhead }, problems, warnings };
}

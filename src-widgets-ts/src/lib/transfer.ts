import { type Ingredient, isRecord } from './data';
import { amount } from './format';
import type { LinkSocket } from './link';

/** How an ingredient is written; the default comes first. */
export const FORMATS = ['nameAmount', 'amountName', 'name', 'json'] as const;
/** One of FORMATS. */
export type Format = (typeof FORMATS)[number];

/** Where the ingredients go. */
export interface Target {
    /** ID of a writable text state; empty: nowhere, so it is not offered. */
    id: string;
    /** How an ingredient is written. */
    format: Format;
}

/** How long the target may take to confirm an item. */
export const CONFIRM_MS = 5_000;
/** Pause between two looks whether it has confirmed, and after an item for a target that does not confirm. */
const POLL_MS = 250;

/**
 * Reads the attributes of the target.
 *
 * @param id Attribute with the state ID
 * @param format Attribute with the format
 * @returns The target, without ID for anything that is no state of an instance
 */
export function targetOf(id: unknown, format: unknown): Target {
    const text = typeof id === 'string' ? id.trim() : '';
    return {
        id: /^(?!system\.)[\w-]+\.\d+\.[^\s*?"']+$/.test(text) ? text : '',
        format: FORMATS.find(entry => entry === format) ?? FORMATS[0],
    };
}

/**
 * The values for the target, one for each ingredient. Lists keep one entry for a name, and a second one often
 * replaces its amount, so the amounts of the same ingredient are put together.
 *
 * In "name, amount" what stands before the first comma is the name, as the Bring adapter reads it. So a comma
 * in the name starts the details, and a decimal comma in the line of an own recipe becomes a point.
 *
 * @param ingredients Chosen ingredients
 * @param language vis-2 language
 * @param format How to write them
 * @returns The values
 */
export function transferItems(ingredients: readonly Ingredient[], language: string, format: Format): string[] {
    const merged = new Map<string, { name: string; amounts: string[] }>();
    for (const ingredient of ingredients) {
        const parts = (
            format === 'nameAmount' ? ingredient.name.replace(/(\d),(?=\d)/g, '$1.').split(',') : [ingredient.name]
        )
            .map(part => part.trim())
            .filter(Boolean);
        const [name, ...rest] = parts;
        if (!name) {
            continue;
        }
        const key = name.toLowerCase();
        const entry = merged.get(key) ?? { name, amounts: [] };
        const text = [...rest, amount(ingredient, language)].filter(Boolean).join(', ');
        if (text) {
            entry.amounts.push(text);
        }
        merged.set(key, entry);
    }
    return [...merged.values()].map(({ name, amounts }) => {
        const sum = amounts.join(' + ');
        switch (format) {
            case 'json':
                return JSON.stringify(sum ? { name, description: sum } : { name });
            case 'name':
                return name;
            case 'amountName':
                return [sum, name].filter(Boolean).join(' ');
            default:
                return [name, sum].filter(Boolean).join(', ');
        }
    });
}

/**
 * Finds what is usually at home. Only whole words count, so "Zucker" is in "brauner Zucker" but not in
 * "Zuckerschoten". Chinese has no spaces between words, there any part counts.
 *
 * @param staples Setting of the instance, separated by commas
 * @returns Whether the name of an ingredient contains one of them
 */
export function stapleTest(staples: unknown): (name: string) => boolean {
    const words = (typeof staples === 'string' ? staples : '')
        .split(/[,;，、\n]/)
        .map(word => word.trim())
        .filter(Boolean)
        .map(word => {
            const text = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            return /\p{Script=Han}/u.test(word) ? text : `(?<![\\p{L}\\p{N}])${text}(?![\\p{L}\\p{N}])`;
        });
    if (!words.length) {
        return () => false;
    }
    const pattern = new RegExp(words.join('|'), 'iu');
    return name => pattern.test(name);
}

const pause = (): Promise<void> => new Promise(resolve => window.setTimeout(resolve, POLL_MS));

async function confirmed(socket: LinkSocket, id: string, value: string): Promise<boolean> {
    for (let waited = 0; waited < CONFIRM_MS; waited += POLL_MS) {
        await pause();
        const state = await socket.getState(id);
        if (isRecord(state) && state.ack === true && state.val === value) {
            return true;
        }
    }
    return false;
}

/** Everything arrived, everything was written but not all of it confirmed, or an item could not be written. */
export type Transfer = 'confirmed' | 'sent' | 'missing' | { failed: string };

/**
 * Writes the items to the target, one after the other. An adapter confirms an item once it has taken it; a state
 * for an own script usually is not confirmed. So a missing confirmation is no error, and after the first one the
 * other items do not wait for theirs.
 *
 * @param socket vis-2 socket
 * @param id State ID
 * @param items Values from transferItems()
 * @returns What became of them; never rejects
 */
export async function transfer(socket: LinkSocket, id: string, items: readonly string[]): Promise<Transfer> {
    // Without the right to read objects nothing is known, and writing shows whether it works.
    if ((await socket.getObject(id).catch(() => undefined)) === null) {
        return 'missing';
    }
    let confirms = true;
    for (const item of items) {
        try {
            await socket.setState(id, item);
        } catch (error) {
            console.warn(`cookidoo: cannot write ${id}: ${String(error)}`);
            return { failed: item };
        }
        if (confirms) {
            confirms = await confirmed(socket, id, item).catch(() => false);
        } else {
            await pause();
        }
    }
    return confirms ? 'confirmed' : 'sent';
}

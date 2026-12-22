import type { Api, RecipeRef } from './api';
import { LOCALES } from './locales';
import {
    createdId,
    MAX_HITS,
    parseSearch,
    parseShopping,
    servingsOf,
    type SearchHit,
    type ShoppingItem,
} from './mapping';
import type { Area } from './objects';
import { isRecord, MAX_TEXT } from './util';

export const COMMANDS = [
    'shoppingList.addItem',
    'shoppingList.checkItem',
    'shoppingList.uncheckItem',
    'shoppingList.removeItem',
    'shoppingList.addRecipe',
    'shoppingList.removeRecipe',
    'shoppingList.clear',
    'recipes.copy',
    'recipes.remove',
    'calendar.addRecipe',
    'calendar.removeRecipe',
    'collections.create',
    'collections.remove',
    'collections.addRecipe',
    'collections.removeRecipe',
    'collections.addManaged',
    'collections.removeManaged',
    'search.recipes',
] as const;

export type CommandName = (typeof COMMANDS)[number];

/** A validated command with its values. */
export type Command =
    | {
          /** Command */
          name: 'shoppingList.addItem';
          /** Item text */
          text: string;
      }
    | {
          /** Command */
          name: 'shoppingList.checkItem' | 'shoppingList.uncheckItem' | 'shoppingList.removeItem';
          /** Item ID or name */
          item: string;
      }
    | {
          /** Command */
          name: 'shoppingList.addRecipe';
          /** Recipe */
          recipe: RecipeRef;
      }
    | {
          /** Command */
          name: 'shoppingList.removeRecipe';
          /** Recipe */
          recipe: string;
      }
    | {
          /** Command */
          name: 'shoppingList.clear';
      }
    | {
          /** Command */
          name: 'recipes.copy' | 'recipes.remove';
          /** Recipe */
          recipe: string;
      }
    | {
          /** Command */
          name: 'calendar.addRecipe' | 'calendar.removeRecipe';
          /** Recipe */
          recipe: RecipeRef;
          /** Day YYYY-MM-DD */
          date: string;
      }
    | {
          /** Command */
          name: 'collections.create';
          /** Collection title */
          title: string;
      }
    | {
          /** Command */
          name: 'collections.remove' | 'collections.addManaged' | 'collections.removeManaged';
          /** Collection ID */
          collection: string;
      }
    | {
          /** Command */
          name: 'collections.addRecipe' | 'collections.removeRecipe';
          /** Collection ID */
          collection: string;
          /** Recipe */
          recipe: string;
      }
    | {
          /** Command */
          name: 'search.recipes';
          /** Search text */
          query: string;
      };

/** A command that cannot run; the message is short English and safe to return to the caller. */
export class CommandError extends Error {}

const R_ID = /^r\d{1,10}$/;
const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const COL_ID = /^col\d{1,10}$/;
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 86_400_000;
const HOSTS = new Set(LOCALES.map(l => new URL(l.origin).hostname));

/** Field of the message object each command reads its single value from. */
const FIELD: Record<CommandName, 'name' | 'item' | 'recipe' | 'title' | 'collection' | 'query' | 'json' | 'none'> = {
    'shoppingList.addItem': 'name',
    'shoppingList.checkItem': 'item',
    'shoppingList.uncheckItem': 'item',
    'shoppingList.removeItem': 'item',
    'shoppingList.addRecipe': 'recipe',
    'shoppingList.removeRecipe': 'recipe',
    'shoppingList.clear': 'none',
    'recipes.copy': 'recipe',
    'recipes.remove': 'recipe',
    'calendar.addRecipe': 'recipe',
    'calendar.removeRecipe': 'recipe',
    'collections.create': 'title',
    'collections.remove': 'collection',
    'collections.addRecipe': 'json',
    'collections.removeRecipe': 'json',
    'collections.addManaged': 'collection',
    'collections.removeManaged': 'collection',
    'search.recipes': 'query',
};

/**
 * True for the name of a command state.
 *
 * @param name state ID relative to the instance
 */
export function isCommand(name: string): name is CommandName {
    return (COMMANDS as readonly string[]).includes(name);
}

/**
 * The area a command changes, fetched again after it ran; undefined for the search, which changes nothing.
 *
 * @param name command name
 */
export function areaOf(name: CommandName): Area | undefined {
    return name === 'search.recipes' ? undefined : (name.split('.')[0] as Area);
}

/**
 * The ID in a Cookidoo URL (last path segment), or the trimmed value itself.
 *
 * @param value untrusted value
 */
function idOf(value: unknown): string | undefined {
    if (typeof value !== 'string') {
        return undefined;
    }
    const text = value.trim();
    if (!text.includes('/')) {
        return text;
    }
    try {
        const url = new URL(text);
        if (url.protocol !== 'https:' || !HOSTS.has(url.hostname.replace(/^www\./, ''))) {
            return undefined;
        }
        return url.pathname.split('/').filter(Boolean).at(-1);
    } catch {
        return undefined;
    }
}

/**
 * A Cookidoo recipe (`r123`) or an own recipe (ULID), given as ID or URL.
 *
 * @param value untrusted value
 */
export function parseRecipe(value: unknown): RecipeRef | undefined {
    const id = idOf(value);
    if (id && R_ID.test(id)) {
        return { id, custom: false };
    }
    const upper = id?.toUpperCase();
    return upper && ULID.test(upper) ? { id: upper, custom: true } : undefined;
}

/**
 * A Vorwerk collection (`col123`) or an own collection (ULID), given as ID or URL.
 *
 * @param value untrusted value
 */
export function parseCollection(value: unknown): string | undefined {
    const id = idOf(value);
    if (id && COL_ID.test(id)) {
        return id;
    }
    const upper = id?.toUpperCase();
    return upper && ULID.test(upper) ? upper : undefined;
}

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

/**
 * The one item an item command means: by ID, else by name (case-insensitive). Among several
 * items of that name the single one whose ticked state differs from the target wins.
 *
 * @param items current shopping list
 * @param value item ID or name
 * @param target what the command does
 */
export function findItem(items: ShoppingItem[], value: string, target: 'check' | 'uncheck' | 'remove'): ShoppingItem {
    const allowed = target === 'remove' ? items.filter(i => i.kind === 'additional') : items;
    const byId = allowed.find(i => i.id === value);
    if (byId) {
        return byId;
    }
    const name = value.toLocaleLowerCase();
    let hits = allowed.filter(i => i.name.toLocaleLowerCase() === name);
    if (hits.length > 1 && target !== 'remove') {
        const open = hits.filter(i => i.checked !== (target === 'check'));
        if (open.length === 1) {
            hits = open;
        }
    }
    if (hits.length === 0) {
        throw new CommandError('not found');
    }
    if (hits.length > 1) {
        throw new CommandError('ambiguous, use the item ID');
    }
    return hits[0];
}

/**
 * The `sendTo`-shaped message for a written state value.
 *
 * @param name command name
 * @param val state value
 */
export function messageFromState(name: CommandName, val: unknown): { message: unknown } | { error: string } {
    const field = FIELD[name];
    if (field === 'none') {
        return val === true ? { message: {} } : { error: 'write true' };
    }
    if (typeof val !== 'string') {
        return { error: 'expects text' };
    }
    if (field === 'json' || (name.startsWith('calendar.') && val.trim().startsWith('{'))) {
        try {
            return { message: JSON.parse(val) as unknown };
        } catch {
            return { error: 'not valid JSON' };
        }
    }
    return { message: { [field]: val } };
}

function text(value: unknown, max: number): string | undefined {
    const t = typeof value === 'string' ? value.trim() : '';
    return t.length >= 1 && t.length <= max ? t : undefined;
}

/**
 * Validates a command message.
 *
 * @param name command name
 * @param message object from `messageFromState` or `sendTo`
 * @param today local date YYYY-MM-DD
 */
export function parseCommand(
    name: CommandName,
    message: unknown,
    today: string,
): { command: Command } | { error: string } {
    if (!isRecord(message)) {
        return { error: 'expects an object' };
    }
    const fail = (what: string): { error: string } => ({ error: `invalid ${what}` });
    switch (name) {
        case 'shoppingList.addItem': {
            const t = text(message.name, 200);
            return t ? { command: { name, text: t } } : fail('name (1–200 characters)');
        }
        case 'shoppingList.checkItem':
        case 'shoppingList.uncheckItem':
        case 'shoppingList.removeItem': {
            // Names are looked up as mapping.ts keeps them.
            const t = text(message.item, MAX_TEXT);
            return t ? { command: { name, item: t } } : fail('item');
        }
        case 'shoppingList.addRecipe': {
            const recipe = parseRecipe(message.recipe);
            return recipe ? { command: { name, recipe } } : fail('recipe');
        }
        case 'shoppingList.removeRecipe': {
            const recipe = parseRecipe(message.recipe);
            return recipe ? { command: { name, recipe: recipe.id } } : fail('recipe');
        }
        case 'shoppingList.clear':
            return { command: { name } };
        case 'recipes.copy':
        case 'recipes.remove': {
            const recipe = parseRecipe(message.recipe);
            const wanted = name === 'recipes.remove';
            return recipe && recipe.custom === wanted
                ? { command: { name, recipe: recipe.id } }
                : fail(wanted ? 'own recipe ID' : 'Cookidoo recipe');
        }
        case 'calendar.addRecipe':
        case 'calendar.removeRecipe': {
            const recipe = parseRecipe(message.recipe);
            const date = message.date === undefined ? today : parseDay(message.date, today);
            if (!recipe) {
                return fail('recipe');
            }
            return date ? { command: { name, recipe, date } } : fail('date (YYYY-MM-DD, −30 to +365 days)');
        }
        case 'collections.create': {
            const t = text(message.title, 100);
            return t ? { command: { name, title: t } } : fail('title (1–100 characters)');
        }
        case 'collections.remove':
        case 'collections.addManaged':
        case 'collections.removeManaged': {
            const collection = parseCollection(message.collection);
            const managed = name !== 'collections.remove';
            return collection && COL_ID.test(collection) === managed
                ? { command: { name, collection } }
                : fail('collection');
        }
        case 'collections.addRecipe':
        case 'collections.removeRecipe': {
            const collection = parseCollection(message.collection);
            const recipe = parseRecipe(message.recipe);
            if (!collection || COL_ID.test(collection)) {
                return fail('collection (one of your own)');
            }
            return recipe && !recipe.custom
                ? { command: { name, collection, recipe: recipe.id } }
                : fail('recipe (Cookidoo recipe)');
        }
        case 'search.recipes': {
            const t = text(message.query, 100);
            return t ? { command: { name, query: t } } : fail('query (1–100 characters)');
        }
    }
}

/** What running a command needs. */
interface CommandDeps {
    /** Cookidoo endpoints */
    api: Api;
    /** Time in epoch milliseconds */
    now: () => number;
}

/** What a command created, changed or found. */
export interface CommandResult {
    /** ID of the item, recipe or collection */
    id?: string;
    /** Hits of a search */
    recipes?: SearchHit[];
}

/**
 * Runs a validated command.
 *
 * @param cmd validated command
 * @param deps API and clock
 */
export async function runCommand(cmd: Command, deps: CommandDeps): Promise<CommandResult> {
    const { api } = deps;
    switch (cmd.name) {
        case 'shoppingList.addItem':
            return { id: createdId(await api.addItems([cmd.text])) };
        case 'shoppingList.checkItem':
        case 'shoppingList.uncheckItem':
        case 'shoppingList.removeItem': {
            const target =
                cmd.name === 'shoppingList.checkItem'
                    ? 'check'
                    : cmd.name === 'shoppingList.uncheckItem'
                      ? 'uncheck'
                      : 'remove';
            const item = findItem(parseShopping(await api.shoppingList()).items, cmd.item, target);
            if (target === 'remove') {
                await api.removeItems([item.id]);
            } else {
                await api.setItemChecked(item.kind, item.id, target === 'check', deps.now());
            }
            return { id: item.id };
        }
        case 'shoppingList.addRecipe':
            await api.addRecipeIngredients(cmd.recipe);
            return { id: cmd.recipe.id };
        case 'shoppingList.removeRecipe': {
            const entry = parseShopping(await api.shoppingList()).recipes.find(
                r => r.id === cmd.recipe || r.ulid === cmd.recipe,
            );
            if (!entry) {
                throw new CommandError('recipe is not on the shopping list');
            }
            await api.removeRecipeIngredients(entry.ulid ?? entry.id);
            return { id: entry.id };
        }
        case 'shoppingList.clear':
            await api.clearShoppingList();
            return {};
        case 'recipes.copy': {
            const servings = servingsOf(await api.recipeDetails(cmd.recipe));
            if (servings === null) {
                throw new CommandError('recipe has no serving size');
            }
            return { id: createdId(await api.copyRecipe(cmd.recipe, servings)) };
        }
        case 'recipes.remove':
            await api.removeOwnRecipe(cmd.recipe);
            return { id: cmd.recipe };
        case 'calendar.addRecipe':
            await api.plan(cmd.date, cmd.recipe);
            return { id: cmd.recipe.id };
        case 'calendar.removeRecipe':
            await api.unplan(cmd.date, cmd.recipe);
            return { id: cmd.recipe.id };
        case 'collections.create':
            return { id: createdId(await api.createCollection(cmd.title)) };
        case 'collections.remove':
            await api.removeCollection(cmd.collection);
            return { id: cmd.collection };
        case 'collections.addRecipe':
            await api.addToCollection(cmd.collection, cmd.recipe);
            return { id: cmd.collection };
        case 'collections.removeRecipe':
            await api.removeFromCollection(cmd.collection, cmd.recipe);
            return { id: cmd.collection };
        case 'collections.addManaged':
            await api.addManaged(cmd.collection);
            return { id: cmd.collection };
        case 'collections.removeManaged':
            await api.removeManaged(cmd.collection);
            return { id: cmd.collection };
        case 'search.recipes':
            return { recipes: parseSearch(await api.searchRecipes(cmd.query, MAX_HITS)) };
    }
}

/** Runs jobs one after another; at most `max` waiting or running. Jobs handle their own errors. */
export class CommandQueue {
    private tail: Promise<void> = Promise.resolve();
    /** Drop callbacks of the jobs that have not started. */
    private readonly waiting: (() => void)[] = [];
    private running = 0;
    private stopped = false;

    /**
     * @param max longest queue
     */
    public constructor(private readonly max = 20) {}

    /** Jobs waiting or running. */
    public get size(): number {
        return this.waiting.length + this.running;
    }

    /**
     * Queues a job; false when the queue is full or stopped.
     *
     * @param job the work, which must not throw
     * @param dropped called instead when the queue is stopped before the job started; must not throw
     */
    public push(job: () => Promise<void>, dropped: () => void = () => undefined): boolean {
        if (this.stopped || this.size >= this.max) {
            return false;
        }
        this.waiting.push(dropped);
        this.tail = this.tail.then(async () => {
            if (this.stopped) {
                return;
            }
            this.waiting.shift();
            this.running++;
            try {
                await job();
            } catch {
                // Jobs report their own errors.
            } finally {
                this.running--;
            }
        });
        return true;
    }

    /** Drops queued jobs; resolves when the running one has finished. */
    public stop(): Promise<void> {
        this.stopped = true;
        this.waiting.splice(0).forEach(dropped => dropped());
        return this.tail;
    }
}

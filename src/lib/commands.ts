import type { Api, RecipeRef, SearchFilter } from './api';
import { parseDay } from './days';
import { LOCALES } from './locales';
import {
    createdId,
    MAX_HITS,
    parseOwnDetails,
    parseRecipeDetails,
    parseSearch,
    parseShopping,
    servingsOf,
    type RecipeDetails,
    type SearchHit,
    type ShoppingItem,
} from './mapping';
import type { Area } from './objects';
import { isRecord, MAX_TEXT, Serial } from './util';

/** A command that cannot run; the message is short English and safe to return to the caller. */
export class CommandError extends Error {}

const R_ID = /^r\d{1,10}$/;
const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const COL_ID = /^col\d{1,10}$/;
const HOSTS = new Set(LOCALES.map(l => new URL(l.origin).hostname));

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

function text(value: unknown, max: number): string | undefined {
    const t = typeof value === 'string' ? value.trim() : '';
    return t.length >= 1 && t.length <= max ? t : undefined;
}

/** Steps of the time filter on the Cookidoo page; the search ignores any other value without an error. */
const MAX_MINUTES: readonly unknown[] = [15, 30, 45];
const MAX_INGREDIENTS = 10;

/**
 * What a search looks for, or what is invalid. An unusable filter is refused, as leaving it out would find too much.
 *
 * @param message untrusted message
 */
function searchFilter(message: Record<string, unknown>): SearchFilter | string {
    const { ingredients, maxMinutes, ownLanguage } = message;
    const filter: SearchFilter = {};
    if (ingredients !== undefined) {
        const names = Array.isArray(ingredients) ? ingredients.map(name => text(name, 100)) : [];
        const usable = names.filter(name => name !== undefined);
        if (!usable.length || usable.length < names.length || names.length > MAX_INGREDIENTS) {
            return `ingredients (list of 1–${MAX_INGREDIENTS} names)`;
        }
        filter.ingredients = usable;
    }
    if (maxMinutes !== undefined) {
        if (!MAX_MINUTES.includes(maxMinutes)) {
            return `maxMinutes (${MAX_MINUTES.join(', ')})`;
        }
        filter.maxMinutes = maxMinutes as number;
    }
    if (ownLanguage !== undefined) {
        if (typeof ownLanguage !== 'boolean') {
            return 'ownLanguage (true or false)';
        }
        filter.ownLanguage = ownLanguage;
    }
    if (message.query !== undefined || !(filter.ingredients || filter.maxMinutes)) {
        const query = text(message.query, 100);
        if (!query) {
            return 'query (1–100 characters)';
        }
        filter.query = query;
    }
    return filter;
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
    /** Details of one recipe with the address of its page */
    recipe?: RecipeDetails & { url: string };
}

/** Everything that makes up one command; `A` are its validated values. */
interface Definition<A extends object> {
    /** The area it changes, fetched again after it ran; undefined when it changes nothing */
    area: Area | undefined;
    /** ID of the state that runs it, when that is not the command name; null: only `sendTo` runs it */
    state?: string | null;
    /** Field of the message a written state value stands for; `json`: the text is the whole message */
    field: 'name' | 'item' | 'recipe' | 'title' | 'collection' | 'query' | 'json' | 'none';
    /** The state also takes the whole message as a JSON object */
    orJson?: true;
    /** The values, or what is invalid */
    parse(message: Record<string, unknown>, today: string): A | string;
    /** Carries it out */
    run(args: A, deps: CommandDeps): Promise<CommandResult>;
}

/**
 * Infers the values of a definition from its `parse`.
 *
 * @param definition the definition
 */
function define<A extends object>(definition: Definition<A>): Definition<A> {
    return definition;
}

/**
 * A command on one item of the shopping list.
 *
 * @param target what it does
 * @param apply carries it out on the item found
 */
function itemCommand(
    target: 'check' | 'uncheck' | 'remove',
    apply: (item: ShoppingItem, deps: CommandDeps) => Promise<unknown>,
): Definition<{ item: string }> {
    return {
        area: 'shoppingList',
        field: 'item',
        parse: message => {
            // Names are looked up as mapping.ts keeps them.
            const item = text(message.item, MAX_TEXT);
            return item ? { item } : 'item';
        },
        run: async (args, deps) => {
            const item = findItem(parseShopping(await deps.api.shoppingList()).items, args.item, target);
            await apply(item, deps);
            return { id: item.id };
        },
    };
}

/**
 * A command on one day of the week plan.
 *
 * @param apply carries it out
 */
function dayCommand(
    apply: (api: Api, date: string, recipe: RecipeRef) => Promise<unknown>,
): Definition<{ recipe: RecipeRef; date: string }> {
    return {
        area: 'calendar',
        field: 'recipe',
        orJson: true,
        parse: (message, today) => {
            const recipe = parseRecipe(message.recipe);
            const date = message.date === undefined ? today : parseDay(message.date, today);
            if (!recipe) {
                return 'recipe';
            }
            return date ? { recipe, date } : 'date (YYYY-MM-DD, −30 to +365 days)';
        },
        run: async ({ recipe, date }, { api }) => {
            await apply(api, date, recipe);
            return { id: recipe.id };
        },
    };
}

/**
 * A command on one whole collection.
 *
 * @param managed true for a Vorwerk collection, false for an own one
 * @param apply carries it out
 */
function collectionCommand(
    managed: boolean,
    apply: (api: Api, collection: string) => Promise<unknown>,
): Definition<{ collection: string }> {
    return {
        area: 'collections',
        field: 'collection',
        parse: message => {
            const collection = parseCollection(message.collection);
            return collection && COL_ID.test(collection) === managed ? { collection } : 'collection';
        },
        run: async ({ collection }, { api }) => {
            await apply(api, collection);
            return { id: collection };
        },
    };
}

/**
 * A command on one recipe of an own collection.
 *
 * @param apply carries it out
 */
function collectionRecipeCommand(
    apply: (api: Api, collection: string, recipe: string) => Promise<unknown>,
): Definition<{ collection: string; recipe: string }> {
    return {
        area: 'collections',
        field: 'json',
        parse: message => {
            const collection = parseCollection(message.collection);
            const recipe = parseRecipe(message.recipe);
            if (!collection || COL_ID.test(collection)) {
                return 'collection (one of your own)';
            }
            return recipe && !recipe.custom ? { collection, recipe: recipe.id } : 'recipe (Cookidoo recipe)';
        },
        run: async ({ collection, recipe }, { api }) => {
            await apply(api, collection, recipe);
            return { id: collection };
        },
    };
}

/** All commands. A new one needs an entry here, its state in objects.ts and its request in api.ts. */
const DEFINITIONS = {
    'shoppingList.addItem': define({
        area: 'shoppingList',
        field: 'name',
        parse: message => {
            const name = text(message.name, 200);
            return name ? { text: name } : 'name (1–200 characters)';
        },
        run: async (args, { api }) => ({ id: createdId(await api.addItems([args.text])) }),
    }),
    'shoppingList.checkItem': itemCommand('check', (item, { api, now }) =>
        api.setItemChecked(item.kind, item.id, true, now()),
    ),
    'shoppingList.uncheckItem': itemCommand('uncheck', (item, { api, now }) =>
        api.setItemChecked(item.kind, item.id, false, now()),
    ),
    'shoppingList.removeItem': itemCommand('remove', (item, { api }) => api.removeItems([item.id])),
    'shoppingList.addRecipe': define({
        area: 'shoppingList',
        field: 'recipe',
        parse: message => {
            const recipe = parseRecipe(message.recipe);
            return recipe ? { recipe } : 'recipe';
        },
        run: async ({ recipe }, { api }) => {
            await api.addRecipeIngredients(recipe);
            return { id: recipe.id };
        },
    }),
    'shoppingList.removeRecipe': define({
        area: 'shoppingList',
        field: 'recipe',
        parse: message => {
            const recipe = parseRecipe(message.recipe);
            return recipe ? { recipe: recipe.id } : 'recipe';
        },
        run: async ({ recipe }, { api }) => {
            const entry = parseShopping(await api.shoppingList()).recipes.find(
                r => r.id === recipe || r.ulid === recipe,
            );
            if (!entry) {
                throw new CommandError('recipe is not on the shopping list');
            }
            await api.removeRecipeIngredients(entry.ulid ?? entry.id);
            return { id: entry.id };
        },
    }),
    'shoppingList.clear': define({
        area: 'shoppingList',
        field: 'none',
        parse: () => ({}),
        run: async (_args, { api }) => {
            await api.clearShoppingList();
            return {};
        },
    }),
    'recipes.details': define({
        area: undefined,
        state: null,
        field: 'recipe',
        parse: message => {
            const recipe = parseRecipe(message.recipe);
            return recipe ? { recipe } : 'recipe';
        },
        run: async ({ recipe }, { api }) => {
            const details = recipe.custom
                ? parseOwnDetails(await api.ownRecipeDetails(recipe.id))
                : parseRecipeDetails(await api.recipeDetails(recipe.id));
            return { recipe: { ...details, url: await api.recipeUrl(recipe) } };
        },
    }),
    'recipes.copy': define({
        area: 'recipes',
        field: 'recipe',
        parse: message => {
            const recipe = parseRecipe(message.recipe);
            return recipe && !recipe.custom ? { recipe: recipe.id } : 'Cookidoo recipe';
        },
        run: async ({ recipe }, { api }) => {
            const servings = servingsOf(await api.recipeDetails(recipe));
            if (servings === null) {
                throw new CommandError('recipe has no serving size');
            }
            return { id: createdId(await api.copyRecipe(recipe, servings)) };
        },
    }),
    'recipes.remove': define({
        area: 'recipes',
        field: 'recipe',
        parse: message => {
            const recipe = parseRecipe(message.recipe);
            return recipe?.custom ? { recipe: recipe.id } : 'own recipe ID';
        },
        run: async ({ recipe }, { api }) => {
            await api.removeOwnRecipe(recipe);
            return { id: recipe };
        },
    }),
    'calendar.addRecipe': dayCommand((api, date, recipe) => api.plan(date, recipe)),
    'calendar.removeRecipe': dayCommand((api, date, recipe) => api.unplan(date, recipe)),
    'collections.create': define({
        area: 'collections',
        field: 'title',
        parse: message => {
            const title = text(message.title, 100);
            return title ? { title } : 'title (1–100 characters)';
        },
        run: async ({ title }, { api }) => ({ id: createdId(await api.createCollection(title)) }),
    }),
    'collections.rename': define({
        area: 'collections',
        field: 'json',
        parse: message => {
            const collection = parseCollection(message.collection);
            const title = text(message.title, 100);
            if (!collection || COL_ID.test(collection)) {
                return 'collection (one of your own)';
            }
            return title ? { collection, title } : 'title (1–100 characters)';
        },
        run: async ({ collection, title }, { api }) => {
            await api.renameCollection(collection, title);
            return { id: collection };
        },
    }),
    'collections.remove': collectionCommand(false, (api, id) => api.removeCollection(id)),
    'collections.addRecipe': collectionRecipeCommand((api, id, recipe) => api.addToCollection(id, recipe)),
    'collections.removeRecipe': collectionRecipeCommand((api, id, recipe) => api.removeFromCollection(id, recipe)),
    'collections.addManaged': collectionCommand(true, (api, id) => api.addManaged(id)),
    'collections.removeManaged': collectionCommand(true, (api, id) => api.removeManaged(id)),
    'search.recipes': define({
        area: undefined,
        state: 'search.query',
        field: 'query',
        orJson: true,
        parse: searchFilter,
        run: async ({ query, ingredients, maxMinutes, ownLanguage }, { api }) => ({
            recipes: parseSearch(await api.searchRecipes({ query, ingredients, maxMinutes, ownLanguage }, MAX_HITS)),
        }),
    }),
    'search.suggestions': define({
        area: undefined,
        state: null,
        field: 'none',
        parse: () => ({}),
        run: async (_args, { api }) => ({ recipes: parseSearch(await api.suggestedRecipes(MAX_HITS)) }),
    }),
};

export type CommandName = keyof typeof DEFINITIONS;

/** A validated command with its values. */
export type Command = {
    [N in CommandName]: { name: N } & ((typeof DEFINITIONS)[N] extends Definition<infer A> ? A : never);
}[CommandName];

export const COMMANDS = Object.keys(DEFINITIONS) as CommandName[];

const definitionOf = (name: CommandName): Definition<object> => DEFINITIONS[name];

/**
 * True for the name of a command.
 *
 * @param name command of a `sendTo` message
 */
export function isCommand(name: string): name is CommandName {
    return (COMMANDS as string[]).includes(name);
}

/**
 * The command a state runs, if any.
 *
 * @param stateId state ID relative to the instance
 */
export function commandOfState(stateId: string): CommandName | undefined {
    return COMMANDS.find(name => {
        const { state = name } = definitionOf(name);
        return state === stateId;
    });
}

/**
 * The area a command changes, fetched again after it ran; undefined for one that only reads.
 *
 * @param name command name
 */
export function areaOf(name: CommandName): Area | undefined {
    return definitionOf(name).area;
}

/**
 * The `sendTo`-shaped message for a written state value.
 *
 * @param name command name
 * @param val state value
 */
export function messageFromState(name: CommandName, val: unknown): { message: unknown } | { error: string } {
    const { field, orJson } = definitionOf(name);
    if (field === 'none') {
        return val === true ? { message: {} } : { error: 'write true' };
    }
    if (typeof val !== 'string') {
        return { error: 'expects text' };
    }
    if (field === 'json' || (orJson && val.trim().startsWith('{'))) {
        try {
            return { message: JSON.parse(val) as unknown };
        } catch {
            return { error: 'not valid JSON' };
        }
    }
    return { message: { [field]: val } };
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
    const args = definitionOf(name).parse(message, today);
    return typeof args === 'string' ? { error: `invalid ${args}` } : { command: { name, ...args } as Command };
}

/**
 * Runs a validated command.
 *
 * @param cmd validated command
 * @param deps API and clock
 */
export function runCommand(cmd: Command, deps: CommandDeps): Promise<CommandResult> {
    return definitionOf(cmd.name).run(cmd, deps);
}

/** Runs jobs one after another; at most `max` waiting or running. Jobs handle their own errors. */
export class CommandQueue {
    private readonly work = new Serial();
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
        void this.work.run(async () => {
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
        return this.work.run(() => Promise.resolve());
    }
}

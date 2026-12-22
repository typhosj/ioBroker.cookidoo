import { CookidooError, isRecord, num, str } from './util';

export const MAX_ENTRIES = 500;
export const MAX_TEXT_STATE = 2000;
export const MAX_PAGES = 20;
export const MAX_HITS = 20;

export type Values = Record<string, string | number | boolean | null>;

/** Told how many entries a list lost to MAX_ENTRIES, for a debug line. */
type OnDrop = (dropped: number) => void;

/**
 * The first MAX_ENTRIES entries.
 *
 * @param entries any list
 * @param onDrop called when entries are left out
 */
export function cap<T>(entries: T[], onDrop?: OnDrop): T[] {
    if (entries.length > MAX_ENTRIES) {
        onDrop?.(entries.length - MAX_ENTRIES);
    }
    return entries.slice(0, MAX_ENTRIES);
}

/**
 * Cut to MAX_TEXT_STATE characters, ending in "…" when cut.
 *
 * @param text any text
 */
export function cutText(text: string): string {
    return text.length > MAX_TEXT_STATE ? `${text.slice(0, MAX_TEXT_STATE - 1)}…` : text;
}

function list(value: unknown, what: string): unknown[] {
    if (!Array.isArray(value)) {
        throw new CookidooError('parse', `${what} is not a list`);
    }
    return value;
}

function object(value: unknown, what: string): Record<string, unknown> {
    if (!isRecord(value)) {
        throw new CookidooError('parse', `${what} is not an object`);
    }
    return value;
}

/**
 * A list with entries but none usable is a malformed answer, not an empty one: the old states stay.
 *
 * @param entries the list as answered
 * @param usable how many entries could be read
 * @param what list name for the error
 */
function requireUsable(entries: unknown[], usable: number, what: string): void {
    if (entries.length && !usable) {
        throw new CookidooError('parse', `${what} has no usable entry`);
    }
}

// ---- shopping list

/** One line of the shopping list. */
export interface ShoppingItem {
    /** Item ID */
    id: string;
    /** Ingredient or item text */
    name: string;
    /** Amount, the lower bound of a range */
    quantity: number | null;
    /** Unit of the amount */
    unit: string | null;
    /** Ticked off */
    checked: boolean;
    /** Recipe ingredient or added by hand */
    kind: 'ingredient' | 'additional';
    /** Recipe of an ingredient */
    recipeId: string | null;
}

/** A recipe on the shopping list. */
interface ShoppingRecipe {
    /** Recipe ID */
    id: string;
    /** Second ID, if Cookidoo sends one */
    ulid: string | null;
    /** Recipe title */
    title: string;
    /** One of the own recipes */
    custom: boolean;
}

/** The parsed shopping list. */
interface Shopping {
    /** All items */
    items: ShoppingItem[];
    /** Recipes the ingredients come from */
    recipes: ShoppingRecipe[];
}

function quantity(value: unknown): number | null {
    // The live service sends 0 for "some", e.g. water without an amount.
    return isRecord(value) ? num(value.value) || num(value.from) || null : null;
}

/**
 * The shopping list: ingredients of the listed recipes, then the additional items.
 *
 * @param raw answer of `pantry:home`
 */
export function parseShopping(raw: unknown): Shopping {
    const root = object(raw, 'shopping list');
    const items: ShoppingItem[] = [];
    const recipes: ShoppingRecipe[] = [];
    const groups: [unknown[], boolean][] = [
        [list(root.recipes, 'shopping list recipes'), false],
        [root.customerRecipes === undefined ? [] : list(root.customerRecipes, 'shopping list own recipes'), true],
    ];
    for (const [entries, custom] of groups) {
        const before = recipes.length;
        for (const entry of entries) {
            if (!isRecord(entry)) {
                continue;
            }
            const id = str(entry.id);
            if (!id) {
                continue;
            }
            recipes.push({ id, ulid: str(entry.ulid), title: str(entry.title) ?? id, custom });
            for (const g of Array.isArray(entry.recipeIngredientGroups) ? entry.recipeIngredientGroups : []) {
                if (!isRecord(g)) {
                    continue;
                }
                const itemId = str(g.id);
                const name = str(g.ingredientNotation);
                if (itemId && name) {
                    items.push({
                        id: itemId,
                        name,
                        quantity: quantity(g.quantity),
                        unit: str(g.unitNotation, 50),
                        checked: g.isOwned === true,
                        kind: 'ingredient',
                        recipeId: id,
                    });
                }
            }
        }
        requireUsable(entries, recipes.length - before, 'shopping list recipes');
    }
    const additional = list(root.additionalItems, 'additional items');
    const ingredients = items.length;
    for (const entry of additional) {
        if (!isRecord(entry)) {
            continue;
        }
        const id = str(entry.id);
        const name = str(entry.name);
        if (id && name) {
            items.push({
                id,
                name,
                quantity: null,
                unit: null,
                checked: entry.isOwned === true,
                kind: 'additional',
                recipeId: null,
            });
        }
    }
    requireUsable(additional, items.length - ingredients, 'additional items');
    return { items, recipes };
}

/**
 * "200 g Zucker": quantity, unit and name of an item.
 *
 * @param item a shopping-list item
 */
export function itemLabel(item: ShoppingItem): string {
    return [item.quantity === null ? null : String(item.quantity), item.unit, item.name].filter(Boolean).join(' ');
}

/**
 * State values of the shopping-list channel.
 *
 * @param s parsed shopping list
 * @param onDrop called for each list cut to MAX_ENTRIES
 */
export function shoppingValues(s: Shopping, onDrop?: OnDrop): Values {
    const open = s.items.filter(i => !i.checked);
    return {
        json: JSON.stringify(cap(s.items, onDrop)),
        text: cutText(open.map(itemLabel).join(', ')),
        count: s.items.length,
        openCount: open.length,
        recipes: JSON.stringify(cap(s.recipes, onDrop).map(r => ({ id: r.id, title: r.title, custom: r.custom }))),
    };
}

// ---- own recipes

/** An own or copied recipe. */
export interface OwnRecipe {
    /** Recipe ID */
    id: string;
    /** Recipe title */
    title: string;
    /** Seconds */
    totalTime: number | null;
    /** Portions */
    servings: number | null;
    /** ID of the recipe it was copied from */
    basedOn: string | null;
}

/**
 * The user's own and copied recipes.
 *
 * @param raw answer of `customer-recipes:recipe-create` (GET)
 */
export function parseOwnRecipes(raw: unknown): OwnRecipe[] {
    const root = object(raw, 'own recipes');
    const result: OwnRecipe[] = [];
    const entries = list(root.items, 'own recipes');
    for (const entry of entries) {
        if (!isRecord(entry) || !isRecord(entry.recipeContent)) {
            continue;
        }
        const id = str(entry.recipeId);
        if (!id) {
            continue;
        }
        const content = entry.recipeContent;
        const based = str(content.isBasedOn);
        result.push({
            id,
            title: str(content.name) ?? id,
            totalTime: num(content.totalTime),
            servings: isRecord(content.yield) ? num(content.yield.value) : null,
            basedOn: based ? (/\/(r\d{1,10})(?:[/?#]|$)/.exec(based)?.[1] ?? null) : null,
        });
    }
    requireUsable(entries, result.length, 'own recipes');
    return result;
}

/**
 * State values of the recipes channel.
 *
 * @param recipes parsed own recipes
 * @param onDrop called when the list is cut to MAX_ENTRIES
 */
export function recipesValues(recipes: OwnRecipe[], onDrop?: OnDrop): Values {
    return { json: JSON.stringify(cap(recipes, onDrop)), count: recipes.length };
}

// ---- recipe search

/** A hit of the recipe search. */
export interface SearchHit {
    /** Recipe ID */
    id: string;
    /** Recipe title */
    title: string;
    /** Seconds */
    totalTime: number | null;
    /** Average rating, up to 5 */
    rating: number | null;
}

/**
 * The first MAX_HITS hits of a recipe search.
 *
 * @param raw answer of `search:home`
 */
export function parseSearch(raw: unknown): SearchHit[] {
    const entries = list(object(raw, 'search result').data, 'search result');
    const hits: SearchHit[] = [];
    for (const entry of entries) {
        const id = isRecord(entry) ? str(entry.id) : null;
        if (isRecord(entry) && id) {
            hits.push({
                id,
                title: str(entry.title) ?? id,
                totalTime: num(entry.totalTime),
                rating: num(entry.rating),
            });
        }
    }
    requireUsable(entries, hits.length, 'search result');
    return hits.slice(0, MAX_HITS);
}

// ---- week plan

/** A recipe in the week plan. */
interface PlanRecipe {
    /** Recipe ID */
    id: string;
    /** Null for an unknown own recipe */
    title: string | null;
    /** Seconds */
    totalTime: number | null;
    /** One of the own recipes */
    custom: boolean;
}

/** One day of the week plan. */
export interface DayPlan {
    /** YYYY-MM-DD */
    date: string;
    /** Planned recipes */
    recipes: PlanRecipe[];
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Days of one `my-week` answer. Own recipes come only as IDs; their titles come from `own`.
 *
 * @param raw answer of `planning:api-my-week-from-date`
 * @param own own recipes by ID
 * @param onDrop called for each day whose recipes are cut to MAX_ENTRIES
 */
export function parseWeek(raw: unknown, own: ReadonlyMap<string, OwnRecipe>, onDrop?: OnDrop): DayPlan[] {
    const root = object(raw, 'week plan');
    const days: DayPlan[] = [];
    const entries = list(root.myDays, 'week plan days');
    for (const day of entries) {
        if (!isRecord(day)) {
            continue;
        }
        const date = str(day.dayKey) ?? str(day.id);
        if (!date || !DAY.test(date)) {
            continue;
        }
        const recipes: PlanRecipe[] = [];
        for (const r of Array.isArray(day.recipes) ? day.recipes : []) {
            const id = isRecord(r) ? str(r.id) : null;
            if (isRecord(r) && id) {
                const time = num(r.totalTime);
                recipes.push({
                    id,
                    title: str(r.title),
                    totalTime: time === null ? null : Math.round(time),
                    custom: false,
                });
            }
        }
        for (const id of Array.isArray(day.customerRecipeIds) ? day.customerRecipeIds : []) {
            const ownId = str(id);
            if (ownId) {
                const recipe = own.get(ownId);
                recipes.push({
                    id: ownId,
                    title: recipe?.title ?? null,
                    totalTime: recipe?.totalTime ?? null,
                    custom: true,
                });
            }
        }
        days.push({ date, recipes: cap(recipes, onDrop) });
    }
    requireUsable(entries, days.length, 'week plan days');
    return days;
}

/**
 * Days of several weeks, one entry per date (the later answer wins), sorted by date.
 *
 * @param weeks parsed answers
 */
export function mergeWeeks(weeks: DayPlan[][]): DayPlan[] {
    const byDate = new Map<string, DayPlan>();
    for (const day of weeks.flat()) {
        byDate.set(day.date, day);
    }
    return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * State values of the calendar channel.
 *
 * @param days merged days
 * @param today local date YYYY-MM-DD
 * @param onDrop called when the week list is cut to MAX_ENTRIES
 */
export function calendarValues(days: DayPlan[], today: string, onDrop?: OnDrop): Values {
    const entry = days.find(d => d.date === today) ?? { date: today, recipes: [] };
    return {
        today: JSON.stringify(entry),
        todayText: cutText(entry.recipes.map(r => r.title ?? r.id).join(', ')),
        week: JSON.stringify(cap(days, onDrop)),
    };
}

// ---- collections

/** A recipe collection. */
export interface Collection {
    /** Collection ID */
    id: string;
    /** Collection title */
    title: string;
    /** Chapters with their recipes */
    chapters: {
        /** Chapter title, may be empty */
        title: string;
        /** Recipes of the chapter */
        recipes: {
            /** Recipe ID */
            id: string;
            /** Recipe title */
            title: string;
        }[];
    }[];
}

/**
 * One page of collections.
 *
 * @param raw answer of `organize:api-custom-list` / `organize:api-managed-list`
 * @param key `customlists` or `managedlists`
 * @param onDrop called for each collection's chapter list and each chapter's recipes cut to MAX_ENTRIES
 */
export function parseCollections(
    raw: unknown,
    key: 'customlists' | 'managedlists',
    onDrop?: OnDrop,
): { collections: Collection[]; totalPages: number } {
    const root = object(raw, 'collections');
    const collections: Collection[] = [];
    const entries = list(root[key], key);
    for (const entry of entries) {
        if (!isRecord(entry)) {
            continue;
        }
        const id = str(entry.id);
        if (!id) {
            continue;
        }
        const chapters = cap((Array.isArray(entry.chapters) ? entry.chapters : []).filter(isRecord), onDrop).map(
            chapter => ({
                title: str(chapter.title) ?? '',
                recipes: cap(
                    (Array.isArray(chapter.recipes) ? chapter.recipes : []).filter(isRecord).flatMap(r => {
                        const recipeId = str(r.id);
                        return recipeId ? [{ id: recipeId, title: str(r.title) ?? recipeId }] : [];
                    }),
                    onDrop,
                ),
            }),
        );
        collections.push({ id, title: str(entry.title) ?? id, chapters });
    }
    requireUsable(entries, collections.length, key);
    const pages = isRecord(root.page) ? num(root.page.totalPages) : null;
    return { collections, totalPages: Math.min(MAX_PAGES, Math.max(1, Math.floor(pages ?? 1))) };
}

// ---- account

/** State of the Cookidoo subscription. */
interface Subscription {
    /** Subscription is running */
    active: boolean;
    /** Level such as PREMIUM */
    level: string | null;
    /** End as epoch milliseconds */
    expires: number | null;
}

/**
 * The active subscription, else the first one listed.
 *
 * @param raw answer of `ownership:subscriptions`
 */
export function parseSubscriptions(raw: unknown): Subscription {
    const entries = list(raw, 'subscriptions');
    const subs = entries.filter(isRecord).filter(s => typeof s.active === 'boolean');
    requireUsable(entries, subs.length, 'subscriptions');
    const sub = subs.find(s => s.active === true) ?? subs[0];
    if (!sub) {
        return { active: false, level: null, expires: null };
    }
    const expires = typeof sub.expires === 'string' ? Date.parse(sub.expires) : NaN;
    return {
        active: sub.active === true,
        level: str(sub.subscriptionLevel, 50),
        expires: Number.isFinite(expires) ? expires : null,
    };
}

/**
 * Paired appliance models such as "TM7".
 *
 * @param raw answer of `customer-devices:thermomix-versions`
 */
export function parseModels(raw: unknown): string[] {
    const entries = list(raw, 'appliance models');
    const models = entries.filter((m): m is string => typeof m === 'string' && /^[A-Za-z0-9]{1,10}$/.test(m));
    requireUsable(entries, models.length, 'appliance models');
    return models;
}

/**
 * Remote-monitoring device IDs of the appliances that are online for monitoring.
 *
 * @param raw answer of `rmi:devices`
 */
export function parseMonitored(raw: unknown): string[] {
    const entries = list(raw, 'monitored appliances');
    const ids = entries.flatMap(d => {
        const id = isRecord(d) ? str(d.deviceId, 200) : null;
        return id ? [id] : [];
    });
    requireUsable(entries, ids.length, 'monitored appliances');
    return ids;
}

/**
 * Serving size of a recipe, null when missing or not positive.
 *
 * @param raw answer of `recipe:details`
 */
export function servingsOf(raw: unknown): number | null {
    const size =
        isRecord(raw) && isRecord(raw.servingSize) && isRecord(raw.servingSize.quantity)
            ? num(raw.servingSize.quantity.value)
            : null;
    return size !== null && size > 0 ? Math.round(size) : null;
}

/**
 * The ID of something the API just created, from the shapes Cookidoo answers with.
 *
 * @param raw answer of a create call
 */
export function createdId(raw: unknown): string | undefined {
    if (!isRecord(raw)) {
        return undefined;
    }
    const first: unknown = Array.isArray(raw.data) ? raw.data[0] : undefined;
    const id =
        str(raw.recipeId) ??
        (isRecord(raw.content) ? str(raw.content.id) : null) ??
        (isRecord(first) ? str(first.id) : null);
    return id ?? undefined;
}

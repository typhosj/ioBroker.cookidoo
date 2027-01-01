import { DAY } from './days';
import { CookidooError, isRecord, MAX_TEXT, num, str } from './util';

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

/**
 * Reads the lists nested in the entries of one answer. One that has entries but none usable is malformed, like
 * an outer list. One that is missing or no list only empties its own entry, unless that is so in every entry:
 * then Cookidoo changed the format, and the old states stay.
 */
class NestedLists {
    private asked = 0;
    private readable = 0;

    /** @param what list name for the error */
    public constructor(private readonly what: string) {}

    /**
     * The usable entries of one nested list.
     *
     * @param value untrusted list
     * @param parse one entry, undefined when it is unusable
     */
    public read<T>(value: unknown, parse: (entry: unknown) => T | undefined): T[] {
        this.asked++;
        if (!Array.isArray(value)) {
            return [];
        }
        this.readable++;
        const entries = value.map(parse).filter(entry => entry !== undefined);
        requireUsable(value, entries.length, this.what);
        return entries;
    }

    /** Throws when none of the lists was readable. Call it after the last `read`. */
    public check(): void {
        if (this.asked && !this.readable) {
            throw new CookidooError('parse', `${this.what} are missing`);
        }
    }
}

// ---- recipe pictures

/** Vorwerk's own pictures, and the photos users upload for their own recipes. */
const IMAGE_HOSTS = ['assets.tmecosys.com', 'ugc.assets.tmecosys.com'];
/** Cookidoo leaves the size of a picture open; this one has about 35 KB. */
const IMAGE_SIZE = 't_web_rdp_recipe_584x480';

/**
 * The address of a recipe picture on one of Vorwerk's image servers, or null for anything else.
 *
 * @param value untrusted address, with `{transformation}` in place of the size
 */
export function imageUrl(value: unknown): string | null {
    // One character more, to notice an address that str() would cut.
    const text = str(value, MAX_TEXT + 1);
    if (!text || text.length > MAX_TEXT) {
        return null;
    }
    try {
        const url = new URL(text.replace('{transformation}', IMAGE_SIZE));
        const trusted = url.protocol === 'https:' && IMAGE_HOSTS.includes(url.host) && !url.username && !url.password;
        return trusted ? url.href : null;
    } catch {
        return null;
    }
}

/**
 * The picture of a recipe. The search and own recipes send `image`, week plan and collections
 * `assets.images`, recipe details `descriptiveAssets`.
 *
 * @param recipe untrusted recipe
 */
function imageOf(recipe: Record<string, unknown>): string | null {
    const sets: unknown[] = [
        Array.isArray(recipe.descriptiveAssets) ? recipe.descriptiveAssets[0] : undefined,
        isRecord(recipe.assets) ? recipe.assets.images : undefined,
    ];
    const candidates = [
        recipe.image,
        ...sets.flatMap(set => (isRecord(set) ? [set.square, set.landscape, set.portrait] : [])),
    ];
    return candidates.map(imageUrl).find(url => url !== null) ?? null;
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
 * One ingredient of a recipe on the shopping list; undefined without ID or name.
 *
 * @param g untrusted entry of `recipeIngredientGroups`
 * @param recipeId its recipe
 */
function ingredient(g: unknown, recipeId: string): ShoppingItem | undefined {
    const id = isRecord(g) ? str(g.id) : null;
    const name = isRecord(g) ? str(g.ingredientNotation) : null;
    if (!isRecord(g) || !id || !name) {
        return undefined;
    }
    return {
        id,
        name,
        quantity: quantity(g.quantity),
        unit: str(g.unitNotation, 50),
        checked: g.isOwned === true,
        kind: 'ingredient',
        recipeId,
    };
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
    const ingredients = new NestedLists('ingredients of the shopping list');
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
            items.push(...ingredients.read(entry.recipeIngredientGroups, g => ingredient(g, id)));
        }
        requireUsable(entries, recipes.length - before, 'shopping list recipes');
    }
    ingredients.check();
    const additional = list(root.additionalItems, 'additional items');
    const before = items.length;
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
    requireUsable(additional, items.length - before, 'additional items');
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
    /** Address of the picture */
    image: string | null;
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
            image: imageOf(content),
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
    /** Address of the picture */
    image: string | null;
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
                image: imageOf(entry),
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
    /** Address of the picture */
    image: string | null;
}

/** One day of the week plan. */
export interface DayPlan {
    /** YYYY-MM-DD */
    date: string;
    /** Planned recipes */
    recipes: PlanRecipe[];
}

/**
 * One Cookidoo recipe of a day; undefined without ID.
 *
 * @param r untrusted entry of `recipes`
 */
function planRecipe(r: unknown): PlanRecipe | undefined {
    const id = isRecord(r) ? str(r.id) : null;
    if (!isRecord(r) || !id) {
        return undefined;
    }
    const time = num(r.totalTime);
    return {
        id,
        title: str(r.title),
        totalTime: time === null ? null : Math.round(time),
        custom: false,
        image: imageOf(r),
    };
}

/**
 * Days of one `my-week` answer. Own recipes come only as IDs; their titles and pictures come from `own`.
 *
 * @param raw answer of `planning:api-my-week-from-date`
 * @param own own recipes by ID
 * @param onDrop called for each day whose recipes are cut to MAX_ENTRIES
 */
export function parseWeek(raw: unknown, own: ReadonlyMap<string, OwnRecipe>, onDrop?: OnDrop): DayPlan[] {
    const root = object(raw, 'week plan');
    const days: DayPlan[] = [];
    const entries = list(root.myDays, 'week plan days');
    const planned = new NestedLists('recipes of the week plan');
    for (const day of entries) {
        if (!isRecord(day)) {
            continue;
        }
        const date = str(day.dayKey) ?? str(day.id);
        if (!date || !DAY.test(date)) {
            continue;
        }
        const ownIds = Array.isArray(day.customerRecipeIds) ? day.customerRecipeIds : [];
        const ownRecipes = ownIds.flatMap((value): PlanRecipe[] => {
            const id = str(value);
            const recipe = id ? own.get(id) : undefined;
            if (!id) {
                return [];
            }
            const { title = null, totalTime = null, image = null } = recipe ?? {};
            return [{ id, title, totalTime, custom: true, image }];
        });
        requireUsable(ownIds, ownRecipes.length, 'own recipes of the week plan');
        // A day with own recipes only may come without the other list.
        const recipes =
            day.recipes === undefined && ownRecipes.length
                ? ownRecipes
                : [...planned.read(day.recipes, planRecipe), ...ownRecipes];
        days.push({ date, recipes: cap(recipes, onDrop) });
    }
    requireUsable(entries, days.length, 'week plan days');
    planned.check();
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

/** Own collections or subscribed Vorwerk collections. */
export type CollectionKind = 'custom' | 'managed';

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
            /** Address of the picture */
            image: string | null;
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
): { collections: Collection[]; totalPages: number | null } {
    const root = object(raw, 'collections');
    const collections: Collection[] = [];
    const entries = list(root[key], key);
    const chapterLists = new NestedLists(`chapters of ${key}`);
    const recipeLists = new NestedLists(`recipes of ${key}`);
    for (const entry of entries) {
        if (!isRecord(entry)) {
            continue;
        }
        const id = str(entry.id);
        if (!id) {
            continue;
        }
        const chapters = cap(
            chapterLists.read(entry.chapters, chapter => (isRecord(chapter) ? chapter : undefined)),
            onDrop,
        ).map(chapter => ({
            title: str(chapter.title) ?? '',
            recipes: cap(
                recipeLists.read(chapter.recipes, r => {
                    const recipeId = isRecord(r) ? str(r.id) : null;
                    return isRecord(r) && recipeId
                        ? { id: recipeId, title: str(r.title) ?? recipeId, image: imageOf(r) }
                        : undefined;
                }),
                onDrop,
            ),
        }));
        collections.push({ id, title: str(entry.title) ?? id, chapters });
    }
    requireUsable(entries, collections.length, key);
    chapterLists.check();
    recipeLists.check();
    const pages = isRecord(root.page) ? num(root.page.totalPages) : null;
    return { collections, totalPages: pages === null ? null : Math.max(1, Math.floor(pages)) };
}

/**
 * How many pages of a collection list to read, at most MAX_PAGES. Without a page count nobody knows whether
 * the list is complete, so that is a malformed answer unless the list is empty.
 *
 * @param first the parsed first page
 * @param first.collections its collections
 * @param first.totalPages its page count
 * @param key list name for the error
 * @param onDrop called with the number of pages left out
 */
export function pagesToRead(
    first: { collections: Collection[]; totalPages: number | null },
    key: string,
    onDrop?: OnDrop,
): number {
    if (first.totalPages === null && first.collections.length) {
        throw new CookidooError('parse', `${key} has no page count`);
    }
    const pages = first.totalPages ?? 1;
    if (pages > MAX_PAGES) {
        onDrop?.(pages - MAX_PAGES);
    }
    return Math.min(MAX_PAGES, pages);
}

/**
 * State values of the collections channel.
 *
 * @param lists own and Vorwerk collections of all pages
 * @param onDrop called for each list cut to MAX_ENTRIES
 */
export function collectionsValues(lists: Record<CollectionKind, Collection[]>, onDrop?: OnDrop): Values {
    return {
        custom: JSON.stringify(cap(lists.custom, onDrop)),
        managed: JSON.stringify(cap(lists.managed, onDrop)),
    };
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

// ---- recipe details

/** An ingredient of a recipe. */
interface Ingredient {
    /** Ingredient, for an own recipe the whole line including the amount */
    name: string;
    /** Amount, the lower bound of a range */
    quantity: number | null;
    /** Upper bound of a range */
    quantityTo: number | null;
    /** Unit of the amount */
    unit: string | null;
    /** How to prepare it, e.g. "in pieces" */
    preparation: string | null;
    /** Can be left out */
    optional: boolean;
}

/** One line of the ingredient list. */
interface IngredientLine extends Ingredient {
    /** What can be used instead */
    alternative: Ingredient | null;
}

/** Some ingredients of a recipe under one title. */
interface IngredientGroup {
    /** Group title, may be empty */
    title: string;
    /** Ingredients of the group */
    items: IngredientLine[];
}

const DIFFICULTIES = ['easy', 'medium', 'advanced'] as const;

/** Nutrition values of a recipe. */
interface Nutrition {
    /** Amount the values are for */
    quantity: number | null;
    /** What `quantity` counts, e.g. "portion" or "g" */
    unit: string | null;
    /** The values in Cookidoo's order */
    values: {
        /** Cookidoo's name, e.g. kcal, protein, carb2, fat */
        type: string;
        /** Amount */
        value: number;
        /** Unit of the amount */
        unit: string | null;
    }[];
}

/** A recipe with its ingredients. */
export interface RecipeDetails {
    /** Recipe ID */
    id: string;
    /** Recipe title */
    title: string;
    /** Address of the picture */
    image: string | null;
    /** Seconds */
    totalTime: number | null;
    /** Working time in seconds */
    activeTime: number | null;
    /** Portions */
    servings: number | null;
    /** What `servings` counts, in the language of the account; null for an own recipe */
    servingsUnit: string | null;
    /** Null when unknown and for an own recipe */
    difficulty: (typeof DIFFICULTIES)[number] | null;
    /** Titles of the categories, in the language of the recipe */
    categories: string[];
    /** Null when Cookidoo sent none that can be read */
    nutrition: Nutrition | null;
    /** Null when Cookidoo sent none that can be read */
    ingredients: IngredientGroup[] | null;
}

/**
 * One ingredient without its alternative; undefined without name.
 *
 * @param raw untrusted entry of `recipeIngredients`
 */
function detailIngredient(raw: unknown): Ingredient | undefined {
    const name = isRecord(raw) ? str(raw.ingredientNotation) : null;
    if (!isRecord(raw) || !name) {
        return undefined;
    }
    const lower = quantity(raw.quantity);
    const upper = isRecord(raw.quantity) ? num(raw.quantity.to) || null : null;
    return {
        name,
        quantity: lower ?? upper,
        quantityTo: lower === null || lower === upper ? null : upper,
        unit: str(raw.unitNotation, 50),
        preparation: str(raw.preparation),
        optional: raw.optional === true,
    };
}

/**
 * The ingredient groups that can be read; null when there is none.
 *
 * @param raw untrusted `recipeIngredientGroups`
 */
function ingredientGroups(raw: unknown): IngredientGroup[] | null {
    const groups = cap(Array.isArray(raw) ? raw : []).flatMap((group: unknown): IngredientGroup[] => {
        if (!isRecord(group) || !Array.isArray(group.recipeIngredients)) {
            return [];
        }
        const items = cap(group.recipeIngredients).flatMap((entry: unknown): IngredientLine[] => {
            const line = detailIngredient(entry);
            const other = isRecord(entry) ? detailIngredient(entry.recipeAlternativeIngredient) : undefined;
            return line ? [{ ...line, alternative: other ?? null }] : [];
        });
        return items.length ? [{ title: str(group.title) ?? '', items }] : [];
    });
    return groups.length ? groups : null;
}

const records = (value: unknown): Record<string, unknown>[] => cap(Array.isArray(value) ? value : []).filter(isRecord);

/**
 * The first nutrition table with values; null when there is none.
 *
 * @param raw untrusted `nutritionGroups`
 */
function nutritionOf(raw: unknown): Nutrition | null {
    for (const table of records(raw).flatMap(group => records(group.recipeNutritions))) {
        const values = records(table.nutritions).flatMap(entry => {
            const type = str(entry.type, 50);
            const value = num(entry.number);
            return type && value !== null ? [{ type, value, unit: str(entry.unittype, 50) }] : [];
        });
        if (values.length) {
            return { quantity: num(table.quantity), unit: str(table.unitNotation, 50), values };
        }
    }
    return null;
}

/**
 * Details of a Cookidoo recipe.
 *
 * @param raw answer of `recipe:details`
 */
export function parseRecipeDetails(raw: unknown): RecipeDetails {
    const root = object(raw, 'recipe details');
    const id = str(root.id);
    const title = str(root.title);
    if (!id || !title) {
        throw new CookidooError('parse', 'recipe details have no ID or title');
    }
    const times = (Array.isArray(root.times) ? root.times : []).filter(isRecord);
    const time = (type: string): number | null => {
        const value = times.find(t => t.type === type)?.quantity;
        return isRecord(value) ? num(value.value) : null;
    };
    return {
        id,
        title,
        image: imageOf(root),
        totalTime: time('totalTime'),
        activeTime: time('activeTime'),
        servings: servingsOf(root),
        servingsUnit: isRecord(root.servingSize) ? str(root.servingSize.unitNotation, 50) : null,
        difficulty: DIFFICULTIES.find(level => level === root.difficulty) ?? null,
        categories: records(root.categories)
            .map(category => str(category.title, 100))
            .filter(title => title !== null),
        nutrition: nutritionOf(root.nutritionGroups),
        ingredients: ingredientGroups(root.recipeIngredientGroups),
    };
}

/**
 * Seconds of a number or of an ISO 8601 duration such as "PT1H30M"; Cookidoo sends either for own recipes.
 *
 * @param value untrusted value
 */
function seconds(value: unknown): number | null {
    const m = typeof value === 'string' ? /^PT(?=\d)(?:(\d{1,6})H)?(?:(\d{1,6})M)?(?:(\d{1,6})S)?$/.exec(value) : null;
    return m ? Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0) : num(value);
}

/**
 * Details of an own recipe. Its ingredients are lines of text, as strings or as `{text}`.
 *
 * @param raw answer of `customer-recipes:recipe-details`
 */
export function parseOwnDetails(raw: unknown): RecipeDetails {
    const root = object(raw, 'own recipe');
    const content = object(root.recipeContent, 'content of the own recipe');
    const id = str(root.recipeId);
    const title = str(content.name);
    if (!id || !title) {
        throw new CookidooError('parse', 'own recipe has no ID or title');
    }
    const lines = [content.recipeIngredient, content.ingredients].find(l => Array.isArray(l) && l.length);
    const items = cap(Array.isArray(lines) ? lines : []).flatMap((line: unknown): IngredientLine[] => {
        const name = str(isRecord(line) ? line.text : line);
        const rest = { quantity: null, quantityTo: null, unit: null, preparation: null };
        return name ? [{ name, ...rest, optional: false, alternative: null }] : [];
    });
    const servings = [content.recipeYield, content.yield].find(isRecord);
    return {
        id,
        title,
        image: imageOf(content),
        totalTime: seconds(content.totalTime),
        activeTime: seconds(content.prepTime),
        servings: servings ? num(servings.value) || null : null,
        servingsUnit: null,
        difficulty: null,
        categories: [],
        nutrition: null,
        ingredients: items.length ? [{ title: '', items }] : null,
    };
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

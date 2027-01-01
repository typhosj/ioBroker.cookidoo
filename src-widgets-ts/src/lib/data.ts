/** One line of the shopping list. */
export interface ShoppingItem {
    /** Item ID */
    id: string;
    /** Ingredient or item text */
    name: string;
    /** Amount */
    quantity: number | null;
    /** Unit of the amount */
    unit: string | null;
    /** Ticked off */
    checked: boolean;
    /** Added by hand, so it can be removed */
    additional: boolean;
}

/** A recipe as a tile shows it. */
export interface Recipe {
    /** Recipe ID */
    id: string;
    /** Title, the ID when unknown */
    title: string;
    /** Address of the picture */
    image: string | null;
    /** Seconds */
    totalTime: number | null;
    /** Average rating, up to 5 */
    rating: number | null;
}

/** One day of the week plan. */
export interface DayPlan {
    /** YYYY-MM-DD */
    date: string;
    /** Planned recipes */
    recipes: Recipe[];
}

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
        recipes: Recipe[];
    }[];
}

/** An ingredient without its alternative. */
export interface Ingredient {
    /** Ingredient, or the whole line for an own recipe */
    name: string;
    /** Amount, the lower end of a range */
    quantity: number | null;
    /** Upper end of a range */
    quantityTo: number | null;
    /** Unit of the amount */
    unit: string | null;
    /** How to prepare it */
    preparation: string | null;
    /** Can be left out */
    optional: boolean;
}

/** One line of the ingredient list. */
export interface IngredientLine extends Ingredient {
    /** What can be used instead */
    alternative: Ingredient | null;
}

const DIFFICULTIES = ['easy', 'medium', 'advanced'] as const;

/** Nutrition values of a recipe. */
export interface Nutrition {
    /** Amount the values are for */
    quantity: number | null;
    /** What `quantity` counts */
    unit: string | null;
    /** Values with Cookidoo's names, e.g. kcal or carb2 */
    values: {
        /** Cookidoo's name */
        type: string;
        /** Amount */
        value: number;
        /** Unit of the amount */
        unit: string | null;
    }[];
}

/** Answer of `recipes.details`. */
export interface RecipeDetails extends Recipe {
    /** Address of the recipe page */
    url: string | null;
    /** Seconds */
    activeTime: number | null;
    /** Portions */
    servings: number | null;
    /** What `servings` counts */
    servingsUnit: string | null;
    /** How hard it is; null when unknown */
    difficulty: (typeof DIFFICULTIES)[number] | null;
    /** Titles of the categories */
    categories: string[];
    /** Null when unknown */
    nutrition: Nutrition | null;
    /** Ingredients by group; null when there are none */
    ingredients:
        | {
              /** Group title, may be empty */
              title: string;
              /** Ingredients of the group */
              items: IngredientLine[];
          }[]
        | null;
}

/**
 * True for a plain object.
 *
 * @param value Any value
 * @returns Whether it is an object, not null and not an array
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim() : null);
const number = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const https = (value: unknown): string | null =>
    typeof value === 'string' && /^https:\/\/[^\s"'<>\\]+$/.test(value) ? value : null;

function entries<T>(value: unknown, parse: (entry: Record<string, unknown>) => T | null): T[] {
    return (Array.isArray(value) ? value : [])
        .filter(isRecord)
        .map(parse)
        .filter(entry => entry !== null);
}

/**
 * The list in a JSON state.
 *
 * @param value State value
 * @param parse One entry, null when it is unusable
 * @returns The usable entries, or null when the value is no list
 */
function listState<T>(value: unknown, parse: (entry: Record<string, unknown>) => T | null): T[] | null {
    try {
        const list: unknown = typeof value === 'string' ? JSON.parse(value) : null;
        return Array.isArray(list) ? entries(list, parse) : null;
    } catch {
        return null;
    }
}

function recipe(entry: Record<string, unknown>): Recipe | null {
    const id = text(entry.id);
    return id
        ? {
              id,
              title: text(entry.title) ?? id,
              image: https(entry.image),
              totalTime: number(entry.totalTime),
              rating: number(entry.rating),
          }
        : null;
}

/**
 * Reads `shoppingList.json`.
 *
 * @param value State value
 * @returns The items, or null when the value is no list
 */
export function parseShoppingList(value: unknown): ShoppingItem[] | null {
    return listState(value, entry => {
        const id = text(entry.id);
        const name = text(entry.name);
        return id && name
            ? {
                  id,
                  name,
                  quantity: number(entry.quantity),
                  unit: text(entry.unit),
                  checked: entry.checked === true,
                  additional: entry.kind === 'additional',
              }
            : null;
    });
}

/**
 * Reads `recipes.json`.
 *
 * @param value State value
 * @returns The recipes, or null when the value is no list
 */
export function parseRecipes(value: unknown): Recipe[] | null {
    return listState(value, recipe);
}

/**
 * Reads `calendar.week`.
 *
 * @param value State value
 * @returns The days that have an entry, or null when the value is no list
 */
export function parseWeek(value: unknown): DayPlan[] | null {
    return listState(value, entry => {
        const date = text(entry.date);
        return date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? { date, recipes: entries(entry.recipes, recipe) } : null;
    });
}

/**
 * Reads `collections.custom` or `collections.managed`.
 *
 * @param value State value
 * @returns The collections, or null when the value is no list
 */
export function parseCollections(value: unknown): Collection[] | null {
    return listState(value, entry => {
        const id = text(entry.id);
        return id
            ? {
                  id,
                  title: text(entry.title) ?? id,
                  chapters: entries(entry.chapters, chapter => ({
                      title: text(chapter.title) ?? '',
                      recipes: entries(chapter.recipes, recipe),
                  })),
              }
            : null;
    });
}

/**
 * Reads the hits of `search.recipes`.
 *
 * @param value `recipes` of the answer
 * @returns The usable hits
 */
export function parseHits(value: unknown): Recipe[] {
    return entries(value, recipe);
}

function ingredient(entry: unknown): Ingredient | null {
    const name = isRecord(entry) ? text(entry.name) : null;
    return isRecord(entry) && name
        ? {
              name,
              quantity: number(entry.quantity),
              quantityTo: number(entry.quantityTo),
              unit: text(entry.unit),
              preparation: text(entry.preparation),
              optional: entry.optional === true,
          }
        : null;
}

function nutrition(value: unknown): Nutrition | null {
    const values = entries(isRecord(value) ? value.values : null, entry => {
        const type = text(entry.type);
        const amount = number(entry.value);
        return type && amount !== null ? { type, value: amount, unit: text(entry.unit) } : null;
    });
    return isRecord(value) && values.length
        ? { quantity: number(value.quantity), unit: text(value.unit), values }
        : null;
}

/**
 * Reads the recipe of `recipes.details`.
 *
 * @param value `recipe` of the answer
 * @returns The details, or null when they are unusable
 */
export function parseDetails(value: unknown): RecipeDetails | null {
    const base = isRecord(value) ? recipe(value) : null;
    if (!isRecord(value) || !base) {
        return null;
    }
    const groups = entries(value.ingredients, group => ({
        title: text(group.title) ?? '',
        items: entries(group.items, (entry): IngredientLine | null => {
            const line = ingredient(entry);
            return line && { ...line, alternative: ingredient(entry.alternative) };
        }),
    })).filter(group => group.items.length);
    return {
        ...base,
        url: https(value.url),
        activeTime: number(value.activeTime),
        servings: number(value.servings),
        servingsUnit: text(value.servingsUnit),
        difficulty: DIFFICULTIES.find(level => level === value.difficulty) ?? null,
        categories: (Array.isArray(value.categories) ? value.categories : []).map(text).filter(title => title !== null),
        nutrition: nutrition(value.nutrition),
        ingredients: groups.length ? groups : null,
    };
}

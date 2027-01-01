import { BROWSER_UA, type TokenSource } from './auth';
import type { Http } from './http';
import type { Locale } from './locales';
import type { CollectionKind } from './mapping';
import { CookidooError, markCycleWide, isRecord, parseJson } from './util';

/** rel → [service, our path template]; resolved from `<origin>/<service>/.well-known/home`. */
export const RELS = {
    'pantry:home': ['shopping', 'shopping/{language}'],
    'pantry:edit-ingredients-ownership': ['shopping', 'shopping/{language}/owned-ingredients/ownership/edit'],
    'pantry:recipe-ingredients': ['shopping', 'shopping/{language}/recipes/add'],
    'pantry:remove-recipe': ['shopping', 'shopping/{language}/recipes/remove'],
    'pantry:add-additional-items-v2': ['shopping', 'shopping/{language}/additional-items/add'],
    'pantry:edit-additional-items-ownership': ['shopping', 'shopping/{language}/additional-items/ownership/edit'],
    'pantry:remove-additional-items': ['shopping', 'shopping/{language}/additional-items/remove'],
    'planning:api-my-week-from-date': ['planning', 'planning/{language}/api/my-week/{day}'],
    'planning:api-my-day': ['planning', 'planning/{language}/api/my-day'],
    'planning:api-my-day-recipes': ['planning', 'planning/{language}/api/my-day/{day}/recipes/{recipe}'],
    'customer-recipes:recipe-create': ['created-recipes', 'created-recipes/{language}'],
    'customer-recipes:recipe-details': ['created-recipes', 'created-recipes/{language}/{id}'],
    'search:home': ['search', 'search/{language}'],
    'recipe:details': ['recipes/recipe', 'recipes/recipe/{language}/{id}'],
    'organize:api-custom-list': ['organize', 'organize/{language}/api/custom-list'],
    'organize:api-custom-list-modify': ['organize', 'organize/{language}/api/custom-list/{id}'],
    'organize:api-custom-list-recipe': ['organize', 'organize/{language}/api/custom-list/{id}/recipes/{recipe}'],
    'organize:api-managed-list': ['organize', 'organize/{language}/api/managed-list'],
    'organize:api-managed-list-single': ['organize', 'organize/{language}/api/managed-list/{id}'],
    'ownership:subscriptions': ['ownership', 'ownership/subscriptions'],
    'customer-devices:thermomix-versions': ['customer-devices', 'customer-devices/api/my-devices/versions'],
} as const satisfies Record<string, readonly [string, string]>;

export type Rel = keyof typeof RELS;

const TOKEN = /\{(\/?)([A-Za-z0-9_]+)\}/g;
/** Cookidoo's token names and which of ours they may stand for (cookidoo-api _KNOWN_TOKEN_ALIASES). */
const ALIASES: Record<string, readonly string[]> = {
    lang: ['language', 'locale'],
    id: ['id'],
    dayKey: ['day'],
    recipeId: ['recipe'],
};

const CUSTOM_RECIPES_ACCEPT = 'application/vnd.vorwerk.customer-recipe.full+json';
const CUSTOM_LIST_ACCEPT = 'application/vnd.vorwerk.organize.custom-list.mobile+json';
const MANAGED_LIST_ACCEPT = 'application/vnd.vorwerk.organize.managed-list.mobile+json';
const HAL_ACCEPT = 'application/vnd.vorwerk.tmde2.rhd.mobile.hal+json, application/hal+json';
const COLLECTION_LISTS = {
    custom: ['organize:api-custom-list', CUSTOM_LIST_ACCEPT],
    managed: ['organize:api-managed-list', MANAGED_LIST_ACCEPT],
} as const;
/** How long a missing link is taken as missing before the endpoints are discovered again. */
const REDISCOVER_MS = 3_600_000;
const RMI_API_VERSION = '2026-06-01';
/** Besides the market's own origin, only hosts of Vorwerk's own domain get the bearer token (seen live: de.tmmobile). */
const TOKEN_HOSTS = '.vorwerk-digital.com';
const RMI_RELS = ['rmi:devices', 'rmi:register-token', 'rmi:unregister'] as const;
type RmiRel = (typeof RMI_RELS)[number];

/** What a recipe search looks for. */
export interface SearchFilter {
    /** search text */
    query?: string;
    /** ingredients the recipes contain, all of them, by the names Cookidoo uses */
    ingredients?: string[];
    /** longest total time; Cookidoo knows only the steps 15, 30 and 45 and ignores any other value */
    maxMinutes?: number;
    /** only recipes in the language of the configured market */
    ownLanguage?: boolean;
}

/** A recipe to add or remove. */
export interface RecipeRef {
    /** recipe ID */
    id: string;
    /** an own recipe (ULID), sent with source CUSTOMER */
    custom: boolean;
}

/**
 * A discovered HAL href in our template shape: literal segments from Cookidoo, our token names.
 * Undefined when the number or the known meaning of the tokens no longer matches.
 *
 * @param href discovered href, possibly absolute and with a `{?…}` query template
 * @param template our template, e.g. `shopping/{language}`
 */
export function normalizeHref(href: string, template: string): string | undefined {
    const path = href.replace(/^https?:\/\/[^/]+/, '').replace(/\{[?&].*$/, '');
    const ours = [...template.matchAll(TOKEN)].map(m => m[2]);
    const theirs = [...path.matchAll(TOKEN)].map(m => m[2]);
    if (ours.length !== theirs.length) {
        return undefined;
    }
    for (let i = 0; i < ours.length; i++) {
        const allowed = Object.hasOwn(ALIASES, theirs[i]) ? ALIASES[theirs[i]] : undefined;
        if (allowed && !allowed.includes(ours[i])) {
            return undefined;
        }
    }
    let i = 0;
    return path.replace(TOKEN, (_match, slash: string) => `${slash}{${ours[i++]}}`).replace(/^\//, '');
}

function halLinks(doc: unknown): Record<string, string> {
    const links = isRecord(doc) ? doc._links : undefined;
    const result: Record<string, string> = {};
    if (!isRecord(links)) {
        return result;
    }
    for (const [rel, value] of Object.entries(links)) {
        const first: unknown = Array.isArray(value) ? value[0] : value;
        const href = typeof first === 'string' ? first : isRecord(first) ? first.href : undefined;
        if (typeof href === 'string') {
            result[rel] = href;
        }
    }
    return result;
}

/** Result of the endpoint discovery. */
interface Endpoints {
    /** Usable links */
    paths: Map<Rel, string>;
    /** Why each other link cannot be used */
    problems: Map<Rel, string>;
    /** Time of the discovery, epoch ms */
    at: number;
}

interface CallOptions {
    json?: unknown;
    accept?: string;
    headers?: Record<string, string>;
    query?: Record<string, string> | [string, string][];
    signOff?: boolean;
}

/** Cookidoo endpoints. Every method returns the parsed JSON answer (or undefined for an empty one). */
export class Api {
    private endpoints: Promise<Endpoints> | undefined;
    private rmi: Promise<Record<RmiRel, string>> | undefined;

    /**
     * @param http HTTP layer
     * @param tokens login
     * @param locale market
     */
    public constructor(
        private readonly http: Http,
        private readonly tokens: TokenSource,
        private readonly locale: Locale,
    ) {}

    // ---- reads

    /** Subscriptions of the account. */
    public subscriptions(): Promise<unknown> {
        return this.rel('GET', 'ownership:subscriptions');
    }

    /** Thermomix models of the account with their software versions. */
    public devices(): Promise<unknown> {
        return this.rel('GET', 'customer-devices:thermomix-versions');
    }

    /** The shopping list: recipes with ingredients and additional items. */
    public shoppingList(): Promise<unknown> {
        return this.rel('GET', 'pantry:home');
    }

    /**
     * The planned week from a day on (YYYY-MM-DD).
     *
     * @param day day as YYYY-MM-DD
     */
    public week(day: string): Promise<unknown> {
        return this.rel('GET', 'planning:api-my-week-from-date', { day });
    }

    /** The own (created) recipes. */
    public ownRecipes(): Promise<unknown> {
        return this.rel('GET', 'customer-recipes:recipe-create', {}, { accept: CUSTOM_RECIPES_ACCEPT });
    }

    /**
     * One page of the own or the subscribed Vorwerk collections.
     *
     * @param kind which list
     * @param page page number from 0
     */
    public collections(kind: CollectionKind, page: number): Promise<unknown> {
        const [rel, accept] = COLLECTION_LISTS[kind];
        return this.rel('GET', rel, {}, { accept, query: { page: String(page) } });
    }

    /**
     * Details of a Vorwerk recipe.
     *
     * @param id ID of the addressed object
     */
    public recipeDetails(id: string): Promise<unknown> {
        return this.rel('GET', 'recipe:details', { id });
    }

    /**
     * Details of an own recipe.
     *
     * @param id ID of the addressed object
     */
    public ownRecipeDetails(id: string): Promise<unknown> {
        return this.rel('GET', 'customer-recipes:recipe-details', { id }, { accept: CUSTOM_RECIPES_ACCEPT });
    }

    /**
     * The address of a recipe page on the Cookidoo site.
     *
     * @param ref the recipe
     */
    public async recipeUrl(ref: RecipeRef): Promise<string> {
        const rel = ref.custom ? 'customer-recipes:recipe-details' : 'recipe:details';
        return `${this.locale.origin}/${await this.path(rel, { id: ref.id })}`;
    }

    // ---- shopping list

    /**
     * Adds free-text items to the shopping list.
     *
     * @param names item names
     */
    public addItems(names: string[]): Promise<unknown> {
        return this.rel('POST', 'pantry:add-additional-items-v2', {}, { json: { itemsValue: names } });
    }

    /**
     * Ticks or unticks a shopping-list entry; `now` is in ms.
     *
     * @param kind which list
     * @param id ID of the addressed object
     * @param checked target state
     * @param now time in ms
     */
    public setItemChecked(
        kind: 'ingredient' | 'additional',
        id: string,
        checked: boolean,
        now: number,
    ): Promise<unknown> {
        const entry = [{ id, isOwned: checked, ownedTimestamp: Math.floor(now / 1000) }];
        return kind === 'additional'
            ? this.rel('POST', 'pantry:edit-additional-items-ownership', {}, { json: { additionalItems: entry } })
            : this.rel('POST', 'pantry:edit-ingredients-ownership', {}, { json: { ingredients: entry } });
    }

    /**
     * Removes additional items.
     *
     * @param ids item IDs
     */
    public removeItems(ids: string[]): Promise<unknown> {
        return this.rel('POST', 'pantry:remove-additional-items', {}, { json: { additionalItemIDs: ids } });
    }

    /**
     * Puts the ingredients of a recipe on the shopping list.
     *
     * @param ref the recipe
     */
    public addRecipeIngredients(ref: RecipeRef): Promise<unknown> {
        const recipeIDs = ref.custom ? [{ id: ref.id, source: 'CUSTOMER' }] : [ref.id];
        return this.rel('POST', 'pantry:recipe-ingredients', {}, { json: { recipeIDs } });
    }

    /**
     * Removes the ingredients of one recipe from the shopping list.
     *
     * @param listId the shopping-list entry's ulid (or its id when it has none)
     */
    public removeRecipeIngredients(listId: string): Promise<unknown> {
        return this.rel('POST', 'pantry:remove-recipe', {}, { json: { recipeIDs: [listId] } });
    }

    /** Empties the shopping list. */
    public clearShoppingList(): Promise<unknown> {
        return this.rel('DELETE', 'pantry:home');
    }

    // ---- week plan

    /**
     * Plans a recipe on a day.
     *
     * @param day day as YYYY-MM-DD
     * @param ref the recipe
     */
    public plan(day: string, ref: RecipeRef): Promise<unknown> {
        const json = ref.custom
            ? { recipeIds: [ref.id], dayKey: day, recipeSource: 'CUSTOMER' }
            : { recipeIds: [ref.id], dayKey: day };
        return this.rel('PUT', 'planning:api-my-day', {}, { json });
    }

    /**
     * Removes a recipe from a day.
     *
     * @param day day as YYYY-MM-DD
     * @param ref the recipe
     */
    public unplan(day: string, ref: RecipeRef): Promise<unknown> {
        return this.rel(
            'DELETE',
            'planning:api-my-day-recipes',
            { day, recipe: ref.id },
            ref.custom ? { query: { recipeSource: 'CUSTOMER' } } : {},
        );
    }

    // ---- recipe search

    /**
     * Searches the Cookidoo recipes.
     *
     * @param filter search text and filters
     * @param limit most hits
     */
    public searchRecipes(filter: SearchFilter, limit: number): Promise<unknown> {
        const query: [string, string][] = filter.query ? [['query', filter.query]] : [];
        // One parameter for each: a list separated by commas is taken as the name of one ingredient.
        query.push(...(filter.ingredients ?? []).map((name): [string, string] => ['ingredients', name]));
        if (filter.maxMinutes) {
            query.push(['totalTime', String(filter.maxMinutes * 60)]);
        }
        if (filter.ownLanguage) {
            // Without the filter all languages are mixed. It knows `de`, not `de-DE`, but `zh-Hans`.
            query.push(['languages', this.locale.language.replace(/-[A-Z]{2}$/, '')]);
        }
        return this.rel('GET', 'search:home', {}, { query: [...query, ['limit', String(limit)]] });
    }

    /**
     * The recipes that Cookidoo shows before anything is searched.
     *
     * @param limit most recipes
     */
    public suggestedRecipes(limit: number): Promise<unknown> {
        return this.searchRecipes({ ownLanguage: true }, limit);
    }

    // ---- own recipes

    /**
     * Copies a Vorwerk recipe into the own recipes.
     *
     * @param id ID of the addressed object
     * @param servings serving size of the copy
     */
    public async copyRecipe(id: string, servings: number): Promise<unknown> {
        const recipeUrl = await this.recipeUrl({ id, custom: false });
        return this.rel('POST', 'customer-recipes:recipe-create', {}, { json: { recipeUrl, servingSize: servings } });
    }

    /**
     * Deletes an own recipe.
     *
     * @param id ID of the addressed object
     */
    public removeOwnRecipe(id: string): Promise<unknown> {
        return this.rel('DELETE', 'customer-recipes:recipe-details', { id });
    }

    // ---- collections

    /**
     * Creates an own collection.
     *
     * @param title collection name
     */
    public createCollection(title: string): Promise<unknown> {
        return this.rel('POST', 'organize:api-custom-list', {}, { json: { title }, accept: CUSTOM_LIST_ACCEPT });
    }

    /**
     * Renames an own collection. The address is the one that adds recipes; what is sent decides.
     *
     * @param id ID of the addressed object
     * @param title new collection name
     */
    public renameCollection(id: string, title: string): Promise<unknown> {
        return this.rel(
            'PUT',
            'organize:api-custom-list-modify',
            { id },
            { json: { title }, accept: CUSTOM_LIST_ACCEPT },
        );
    }

    /**
     * Deletes an own collection.
     *
     * @param id ID of the addressed object
     */
    public removeCollection(id: string): Promise<unknown> {
        return this.rel('DELETE', 'organize:api-custom-list-modify', { id }, { accept: CUSTOM_LIST_ACCEPT });
    }

    /**
     * Adds a recipe to an own collection.
     *
     * @param id ID of the addressed object
     * @param recipeId ID of the recipe
     */
    public addToCollection(id: string, recipeId: string): Promise<unknown> {
        return this.rel('PUT', 'organize:api-custom-list-modify', { id }, { json: { recipeIds: [recipeId] } });
    }

    /**
     * Removes a recipe from an own collection.
     *
     * @param id ID of the addressed object
     * @param recipeId ID of the recipe
     */
    public removeFromCollection(id: string, recipeId: string): Promise<unknown> {
        return this.rel('DELETE', 'organize:api-custom-list-recipe', { id, recipe: recipeId });
    }

    /**
     * Subscribes a Vorwerk collection.
     *
     * @param id ID of the addressed object
     */
    public addManaged(id: string): Promise<unknown> {
        return this.rel(
            'POST',
            'organize:api-managed-list',
            {},
            { json: { collectionId: id }, accept: MANAGED_LIST_ACCEPT },
        );
    }

    /**
     * Unsubscribes a Vorwerk collection.
     *
     * @param id ID of the addressed object
     */
    public removeManaged(id: string): Promise<unknown> {
        return this.rel('DELETE', 'organize:api-managed-list-single', { id }, { accept: MANAGED_LIST_ACCEPT });
    }

    // ---- remote monitoring

    /** Appliances with remote monitoring. */
    public async monitoredDevices(): Promise<unknown> {
        return this.call('GET', await this.rmiLink('rmi:devices'));
    }

    /**
     * Registers an FCM token for push messages.
     *
     * @param token FCM token
     * @param mobileAppId ID of this app installation
     */
    public async registerToken(token: string, mobileAppId: string): Promise<unknown> {
        return this.call('POST', await this.rmiLink('rmi:register-token'), {
            json: { token, bundleId: 'com.vorwerk.cookidoo', platform: 'AN', mobileAppId },
            headers: { 'rmi-api-version': RMI_API_VERSION },
        });
    }

    /**
     * Unregisters an FCM token.
     *
     * @param token FCM token
     */
    public async unregisterToken(token: string): Promise<unknown> {
        return this.call('DELETE', await this.rmiLink('rmi:unregister'), {
            signOff: true,
            json: { tokens: [token] },
            headers: { 'rmi-api-version': RMI_API_VERSION },
        });
    }

    // ---- plumbing

    /**
     * Calls the endpoint behind a rel.
     *
     * @param method HTTP method
     * @param rel name of the link
     * @param vars template values
     * @param options body, headers and query
     */
    private async rel(
        method: string,
        rel: Rel,
        vars: Record<string, string> = {},
        options: CallOptions = {},
    ): Promise<unknown> {
        return this.call(method, `${this.locale.origin}/${await this.path(rel, vars)}`, options);
    }

    /**
     * The discovered path of a rel with its values filled in, encoded.
     *
     * @param rel name of the link
     * @param vars template values
     */
    private async path(rel: Rel, vars: Record<string, string>): Promise<string> {
        const cached = this.discovered();
        let found = await cached;
        if (!found.paths.has(rel) && Date.now() - found.at >= REDISCOVER_MS) {
            if (this.endpoints === cached) {
                this.endpoints = undefined;
            }
            found = await this.discovered();
        }
        const template = found.paths.get(rel);
        if (!template) {
            throw new CookidooError('parse', found.problems.get(rel) ?? `no path for ${rel}`);
        }
        const values: Record<string, string> = { language: this.locale.language, ...vars };
        return template.replace(TOKEN, (_match, slash: string, name: string) => {
            const value = values[name];
            if (value === undefined) {
                throw new CookidooError('parse', `${rel} needs ${name}`);
            }
            return `${slash}${encodeURIComponent(value)}`;
        });
    }

    /** Discovery result, cached; a failure is not cached and affects every call. */
    private discovered(): Promise<Endpoints> {
        this.endpoints ??= this.discover().catch((error: unknown) => {
            this.endpoints = undefined;
            throw markCycleWide(error);
        });
        return this.endpoints;
    }

    /** Reads the discovery documents of all services. A missing link fails only the requests that need it. */
    private async discover(): Promise<Endpoints> {
        const links = new Map<string, Record<string, string>>();
        // One after another: eight requests once per run, no burst towards Cloudflare.
        for (const service of new Set(Object.values(RELS).map(([s]) => s))) {
            const r = await this.http.request(`${this.locale.origin}/${service}/.well-known/home`, {
                headers: { accept: 'application/json', 'user-agent': BROWSER_UA },
            });
            if (r.status !== 200) {
                throw new CookidooError('request', `endpoint discovery for ${service} answered ${r.status}`, r.status);
            }
            links.set(service, halLinks(parseJson(r.text, `endpoint discovery for ${service}`)));
        }
        const paths = new Map<Rel, string>();
        const problems = new Map<Rel, string>();
        for (const [rel, [service, template]] of Object.entries(RELS) as [Rel, readonly [string, string]][]) {
            const href = links.get(service)?.[rel];
            const path = href && normalizeHref(href, template);
            if (path) {
                paths.set(rel, path);
            } else {
                problems.set(
                    rel,
                    href ? `Cookidoo changed the shape of ${rel}` : `Cookidoo no longer publishes ${rel}`,
                );
            }
        }
        if (!paths.size) {
            throw new CookidooError('parse', 'endpoint discovery found no known link');
        }
        return { paths, problems, at: Date.now() };
    }

    /**
     * A remote-monitoring link without its query template. The links are resolved once; an unusable
     * rmi-config is not cached.
     *
     * @param rel name of the link
     */
    private async rmiLink(rel: RmiRel): Promise<string> {
        this.rmi ??= this.resolveRmi().catch((error: unknown) => {
            this.rmi = undefined;
            throw error;
        });
        return (await this.rmi)[rel].split('{')[0];
    }

    /** Follows mobile-home to the remote-monitoring links; all of them must be present and usable. */
    private async resolveRmi(): Promise<Record<RmiRel, string>> {
        const home = halLinks(
            await this.call('GET', `${this.locale.origin}/.well-known/mobile-home`, { accept: HAL_ACCEPT }),
        );
        const config = home['tmde2:rmi-config'];
        if (!config) {
            throw new CookidooError('parse', 'Cookidoo no longer publishes tmde2:rmi-config');
        }
        this.checkTarget(config, 'tmde2:rmi-config');
        const links = halLinks(await this.call('GET', config, { accept: HAL_ACCEPT }));
        for (const rel of RMI_RELS) {
            if (!links[rel]) {
                throw new CookidooError('parse', `Cookidoo no longer publishes ${rel}`);
            }
            this.checkTarget(links[rel].split('{')[0], rel);
        }
        return links;
    }

    /**
     * Links from HAL answers are untrusted: the token only leaves for https hosts of Vorwerk.
     *
     * @param url the URL about to get the bearer token
     * @param rel name of the link, for the error text
     */
    private checkTarget(url: string, rel = 'a request'): URL {
        const target = URL.canParse(url) ? new URL(url) : undefined;
        if (
            target?.protocol !== 'https:' ||
            target.username ||
            target.password ||
            (target.origin !== this.locale.origin && !target.hostname.endsWith(TOKEN_HOSTS))
        ) {
            const host = target?.host ? ` on ${target.host}` : '';
            throw new CookidooError('parse', `Cookidoo published an unexpected target for ${rel}${host}`);
        }
        return target;
    }

    /**
     * One authorized request, repeated once after a 401.
     *
     * @param method HTTP method
     * @param url absolute URL
     * @param options body, headers and query
     */
    private async call(method: string, url: string, options: CallOptions = {}): Promise<unknown> {
        const target = options.query ? `${url}?${new URLSearchParams(options.query).toString()}` : url;
        const what = `${method} ${this.checkTarget(url).pathname}`;
        for (let attempt = 0; ; attempt++) {
            const token = await this.tokens.accessToken();
            const r = await this.http.request(target, {
                method,
                json: options.json,
                signOff: options.signOff,
                headers: {
                    accept: options.accept ?? 'application/json',
                    authorization: `Bearer ${token}`,
                    ...options.headers,
                },
            });
            if (r.status === 401 && attempt === 0) {
                await this.tokens.renew();
                continue;
            }
            if (r.status < 200 || r.status > 299) {
                throw new CookidooError('request', `${what} answered ${r.status}`, r.status);
            }
            return parseJson(r.text, what);
        }
    }
}

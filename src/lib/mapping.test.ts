import { expect } from 'chai';
import { fixture } from '../../test/fakes';
import {
    MAX_ENTRIES,
    MAX_PAGES,
    MAX_TEXT_STATE,
    calendarValues,
    cap,
    createdId,
    cutText,
    imageUrl,
    mergeWeeks,
    pagesToRead,
    parseCollections,
    parseModels,
    parseMonitored,
    parseOwnDetails,
    parseOwnRecipes,
    parseRecipeDetails,
    parseSearch,
    parseShopping,
    parseSubscriptions,
    parseWeek,
    recipesValues,
    servingsOf,
    shoppingValues,
} from './mapping';
import { CookidooError } from './util';

/**
 * The address of a fixture picture as the states hold it.
 *
 * @param name last part of the address
 */
const picture = (name: string): string =>
    `https://assets.tmecosys.com/image/upload/t_web_rdp_recipe_584x480/img/recipe/${name}`;

describe('mapping', () => {
    it('keeps pictures of the image servers only and fills in the size', () => {
        const base = 'https://assets.tmecosys.com/image/upload';
        expect(imageUrl(`${base}/{transformation}/img/recipe/a`)).to.equal(picture('a'));
        expect(imageUrl(`${base}/t_x/a.jpg`)).to.equal(`${base}/t_x/a.jpg`);
        // Photos that users upload for their own recipes.
        expect(imageUrl('https://ugc.assets.tmecosys.com/image/upload/{transformation}/prod/img/a.jpg')).to.equal(
            'https://ugc.assets.tmecosys.com/image/upload/t_web_rdp_recipe_584x480/prod/img/a.jpg',
        );
        const longest = `${base}/${'a'.repeat(500 - base.length - 1)}`;
        expect(imageUrl(longest)).to.equal(longest);
        for (const bad of [
            undefined,
            null,
            5,
            {},
            '',
            'prod/img/customer-recipe/a.jpg',
            `${longest}a`,
            'http://assets.tmecosys.com/a',
            'https://assets.tmecosys.com:8443/a',
            'https://user:pw@assets.tmecosys.com/a',
            'https://assets.tmecosys.com.evil.example/a',
            'https://evil.assets.tmecosys.com/a',
            'https://evil.example/assets.tmecosys.com/a',
            'javascript:alert(1)',
        ]) {
            expect(imageUrl(bad), JSON.stringify(bad)).to.equal(null);
        }
    });

    it('takes the first usable picture and never drops a recipe for a bad one', () => {
        const image = (recipe: object): string | null => parseSearch({ data: [{ id: 'r1', ...recipe }] })[0].image;
        const good = 'https://assets.tmecosys.com/image/upload/{transformation}/img/recipe/a';
        expect(image({ image: 'https://evil.example/a', descriptiveAssets: [{ square: good }] })).to.equal(
            picture('a'),
        );
        expect(image({ descriptiveAssets: [{ square: '', landscape: good }] })).to.equal(picture('a'));
        expect(image({ assets: { images: { portrait: good } } })).to.equal(picture('a'));
        for (const assets of ['x', null, [], { images: 'x' }, { images: { square: 5 } }]) {
            expect(image({ image: 5, descriptiveAssets: assets, assets }), JSON.stringify(assets)).to.equal(null);
        }
        expect(image({ descriptiveAssets: [null] })).to.equal(null);
    });

    it('reads search hits, also without time and rating', () => {
        expect(parseSearch(fixture('search.json'))).to.deep.equal([
            { id: 'r100001', title: 'Kürbissuppe', totalTime: 1800, rating: 4.7, image: picture('soup') },
            { id: 'r100002', title: 'Kürbis-Kokos-Suppe', totalTime: null, rating: null, image: null },
        ]);
        expect(parseSearch({ data: [] })).to.deep.equal([]);
        const many = Array.from({ length: 21 }, (_v, i) => ({ id: `r${i}`, title: 'x' }));
        expect(parseSearch({ data: many })).to.have.length(20);
        expect(parseSearch({ data: [null, { title: 'no ID' }, { id: 'r1' }] })).to.deep.equal([
            { id: 'r1', title: 'r1', totalTime: null, rating: null, image: null },
        ]);
        for (const bad of [undefined, null, [], {}, { data: 'x' }, { data: [{}] }]) {
            expect(() => parseSearch(bad), JSON.stringify(bad)).to.throw(CookidooError);
        }
    });

    it('treats the amount 0 as no amount', () => {
        const parse = (quantity: unknown): ReturnType<typeof parseShopping> =>
            parseShopping({
                recipes: [
                    {
                        id: 'r1',
                        title: 'Pasta',
                        recipeIngredientGroups: [{ id: 'A', ingredientNotation: 'Wasser', isOwned: false, quantity }],
                    },
                ],
                additionalItems: [],
            });
        expect(parse({ value: 0 }).items[0].quantity).to.equal(null);
        expect(parse({ value: 0.5 }).items[0].quantity).to.equal(0.5);
        expect(parse({ from: 0, to: 2 }).items[0].quantity).to.equal(null);
        expect(shoppingValues(parse({ value: 0 })).text).to.equal('Wasser');
    });

    it('reads recipe ingredients and additional items of the shopping list', () => {
        const s = parseShopping(fixture('shopping.json'));
        expect(s.items).to.have.length(6);
        expect(s.items[0]).to.deep.equal({
            id: '01JBS24P4DVD34T4HS2KM292VT',
            name: 'Zucker',
            quantity: 200,
            unit: 'g',
            checked: false,
            kind: 'ingredient',
            recipeId: 'r907016',
        });
        expect(s.items.find(i => i.name === 'Orangen')?.quantity).to.equal(1);
        expect(s.items.find(i => i.name === 'Eiweiß')?.unit).to.equal(null);
        expect(s.items.find(i => i.name === '130 g Zwiebel')).to.include({
            quantity: null,
            unit: null,
            recipeId: '01K2CTJ9Y1BABRG5MXK44CFZS4',
        });
        expect(s.recipes).to.deep.equal([
            { id: 'r907016', ulid: '01JBS3P8KHNEE21AWD9SYF4Z5M', title: 'Mini-Pavlova mit Orangen', custom: false },
            {
                id: '01K2CTJ9Y1BABRG5MXK44CFZS4',
                ulid: '01K2CTZSSKFKJWPM71017SJYMC',
                title: 'Vongole alla marinara',
                custom: true,
            },
        ]);
    });

    it('turns the shopping list into states', () => {
        const v = shoppingValues(parseShopping(fixture('shopping.json')));
        expect(v.count).to.equal(6);
        expect(v.openCount).to.equal(4);
        expect(v.text).to.equal('200 g Zucker, 1 Stück Orangen, 130 g Zwiebel, Milch');
        expect(JSON.parse(v.recipes as string)).to.deep.equal([
            { id: 'r907016', title: 'Mini-Pavlova mit Orangen', custom: false },
            { id: '01K2CTJ9Y1BABRG5MXK44CFZS4', title: 'Vongole alla marinara', custom: true },
        ]);
        expect(JSON.parse(v.json as string)).to.have.length(6);
    });

    it('rejects a shopping list without its lists and skips broken entries', () => {
        expect(() => parseShopping({})).to.throw(CookidooError);
        expect(() => parseShopping([])).to.throw(CookidooError);
        const s = parseShopping({
            recipes: [
                null,
                { title: 'no id' },
                { id: 'r1', recipeIngredientGroups: [{ id: 'x' }, 'bad', { id: 'i', ingredientNotation: 'Mehl' }] },
            ],
            additionalItems: [{ id: 'a' }, { name: 'b' }, { id: 'c', name: 'ok' }],
        });
        expect(s.items.map(i => i.id)).to.deep.equal(['i', 'c']);
        expect(s.recipes).to.deep.equal([{ id: 'r1', ulid: null, title: 'r1', custom: false }]);
    });

    it('caps lists and texts', () => {
        expect(cap(Array.from({ length: 600 }, (_, i) => i))).to.have.length(MAX_ENTRIES);
        expect(cutText('x'.repeat(2500))).to.have.length(MAX_TEXT_STATE);
        expect(cutText('short')).to.equal('short');
        const exact = 'x'.repeat(MAX_TEXT_STATE);
        expect(cutText(exact)).to.equal(exact);
        expect(cutText(`${exact}y`)).to.equal(`${'x'.repeat(MAX_TEXT_STATE - 1)}…`);
        const many = {
            recipes: [],
            additionalItems: Array.from({ length: 600 }, (_, i) => ({
                id: `id${i}`,
                name: `item ${i}`,
                isOwned: false,
            })),
        };
        const v = shoppingValues(parseShopping(many));
        expect(JSON.parse(v.json as string)).to.have.length(500);
        expect(v.count).to.equal(600);
        expect((v.text as string).length).to.be.at.most(2000);
    });

    it('reads the week plan with own recipes', () => {
        const own = new Map(parseOwnRecipes(fixture('own-recipes.json')).map(r => [r.id, r]));
        const days = parseWeek(fixture('week.json'), own);
        expect(days[0]).to.deep.equal({
            date: '2026-12-21',
            recipes: [
                { id: 'r214846', title: 'Waffeln', totalTime: 1500, custom: false, image: picture('waffles') },
                {
                    id: '01K2CTJ9Y1BABRG5MXK44CFZS4',
                    title: 'Vongole alla marinara',
                    totalTime: 1800,
                    custom: true,
                    image: picture('clams'),
                },
            ],
        });
        expect(parseWeek(fixture('week.json'), new Map())[0].recipes[1]).to.deep.equal({
            id: '01K2CTJ9Y1BABRG5MXK44CFZS4',
            title: null,
            totalTime: null,
            custom: true,
            image: null,
        });
        expect(() => parseWeek({}, own)).to.throw(CookidooError);
        expect(
            parseWeek({ myDays: [{ dayKey: '21.12.2026' }, { dayKey: '2026-12-22', recipes: [] }] }, own),
        ).to.deep.equal([{ date: '2026-12-22', recipes: [] }]);
    });

    it('merges weeks and builds today', () => {
        const a = [
            { date: '2026-12-22', recipes: [] },
            { date: '2026-12-21', recipes: [] },
        ];
        const b = [
            {
                date: '2026-12-22',
                recipes: [{ id: 'r1', title: 'X', totalTime: null, custom: false, image: null }],
            },
        ];
        expect(mergeWeeks([a, b]).map(d => d.date)).to.deep.equal(['2026-12-21', '2026-12-22']);
        expect(mergeWeeks([a, b])[1].recipes).to.have.length(1);
        const v = calendarValues(mergeWeeks([a, b]), '2026-12-22');
        expect(JSON.parse(v.today as string)).to.deep.equal(b[0]);
        expect(v.todayText).to.equal('X');
        expect(JSON.parse(calendarValues([], '2026-12-25').today as string)).to.deep.equal({
            date: '2026-12-25',
            recipes: [],
        });
    });

    it('reads own recipes', () => {
        expect(parseOwnRecipes(fixture('own-recipes.json'))).to.deep.equal([
            {
                id: '01K2CTJ9Y1BABRG5MXK44CFZS4',
                title: 'Vongole alla marinara',
                totalTime: 1800,
                servings: 6,
                basedOn: 'r166987',
                image: picture('clams'),
            },
        ]);
        expect(recipesValues([]).count).to.equal(0);
        expect(() => parseOwnRecipes({ meta: {} })).to.throw(CookidooError);
    });

    it('reads the details of a Cookidoo recipe', () => {
        const none = { quantityTo: null, preparation: null, optional: false };
        expect(parseRecipeDetails(fixture('recipe-details.json'))).to.deep.equal({
            id: 'r166987',
            title: 'Spaghetti alle vongole',
            image: picture('clams'),
            totalTime: 1800,
            activeTime: 600,
            servings: 4,
            servingsUnit: 'Portionen',
            difficulty: 'easy',
            categories: ['Vorspeisen und Salate'],
            nutrition: {
                quantity: 1,
                unit: 'Portion',
                values: [
                    { type: 'protein', value: 15.85, unit: 'g' },
                    { type: 'kcal', value: 235, unit: 'kcal' },
                ],
            },
            ingredients: [
                {
                    title: '',
                    items: [
                        { ...none, name: 'Olivenöl', quantity: 25, quantityTo: 30, unit: 'g', alternative: null },
                        {
                            name: 'Gewürzpaste',
                            quantity: 1,
                            quantityTo: null,
                            unit: 'geh. TL',
                            preparation: 'in Stücken',
                            optional: true,
                            alternative: { ...none, name: 'Brühe', quantity: 1, unit: 'Würfel' },
                        },
                        { ...none, name: 'Wasser', quantity: null, unit: null, alternative: null },
                    ],
                },
            ],
        });
    });

    it('reads recipe details without optional parts and refuses those without ID or title', () => {
        const bare = { id: 'r1', title: 'X' };
        const empty = {
            ...bare,
            image: null,
            totalTime: null,
            activeTime: null,
            servings: null,
            servingsUnit: null,
            difficulty: null,
            categories: [],
            nutrition: null,
            ingredients: null,
        };
        expect(parseRecipeDetails(bare)).to.deep.equal(empty);
        for (const odd of [
            { times: 'x', servingSize: 'x', recipeIngredientGroups: 'x' },
            { times: [null, { type: 'totalTime' }], servingSize: {}, recipeIngredientGroups: [] },
            { difficulty: 'hard', categories: 'x', nutritionGroups: 'x' },
            { difficulty: 5, categories: [null, {}, { title: 5 }], nutritionGroups: [null, { recipeNutritions: 'x' }] },
            { nutritionGroups: [{ recipeNutritions: [null, { nutritions: 'x' }, { nutritions: [null, {}] }] }] },
            { nutritionGroups: [{ recipeNutritions: [{ nutritions: [{ type: 'fat', number: 'x' }] }] }] },
            { recipeIngredientGroups: [null, {}, { recipeIngredients: 'x' }, { recipeIngredients: [null, {}] }] },
        ]) {
            expect(parseRecipeDetails({ ...bare, ...odd }), JSON.stringify(odd)).to.deep.equal(empty);
        }
        for (const bad of [undefined, null, [], 'x', {}, { id: 'r1' }, { title: 'X' }, { id: 5, title: 'X' }]) {
            expect(() => parseRecipeDetails(bad), JSON.stringify(bad)).to.throw(CookidooError);
        }
    });

    it('reads odd amounts and caps ingredients and groups', () => {
        const details = (recipeIngredientGroups: unknown): ReturnType<typeof parseRecipeDetails>['ingredients'] =>
            parseRecipeDetails({ id: 'r1', title: 'X', recipeIngredientGroups }).ingredients;
        const amount = (quantity: unknown): unknown[] => {
            const line = details([{ recipeIngredients: [{ ingredientNotation: 'a', quantity }] }])?.[0].items[0];
            return [line?.quantity, line?.quantityTo];
        };
        expect(amount({ from: 0, to: 5 })).to.deep.equal([5, null]);
        expect(amount({ from: 5, to: 5 })).to.deep.equal([5, null]);
        expect(amount({ from: 5 })).to.deep.equal([5, null]);
        expect(amount({ value: 'x' })).to.deep.equal([null, null]);
        expect(amount(undefined)).to.deep.equal([null, null]);
        const lines = Array.from({ length: MAX_ENTRIES + 1 }, () => ({ ingredientNotation: 'a' }));
        expect(details([{ recipeIngredients: lines }])?.[0].items).to.have.length(MAX_ENTRIES);
        expect(details(lines.map(line => ({ recipeIngredients: [line] })))).to.have.length(MAX_ENTRIES);
    });

    it('takes the first nutrition table that has values', () => {
        const table = (value: number, quantity?: unknown): object => ({
            quantity,
            nutritions: [{ type: 'fat', number: value }],
        });
        const nutritionGroups = [{ recipeNutritions: [{ nutritions: [] }, table(0, 'x'), table(2, 1)] }];
        expect(parseRecipeDetails({ id: 'r1', title: 'X', nutritionGroups }).nutrition).to.deep.equal({
            quantity: null,
            unit: null,
            values: [{ type: 'fat', value: 0, unit: null }],
        });
    });

    it('reads the details of an own recipe in both forms', () => {
        const line = { quantity: null, quantityTo: null, unit: null, preparation: null, optional: false };
        const own = fixture('own-recipe-details.json') as { recipeContent: object };
        const expected = {
            id: '01K2CTJ9Y1BABRG5MXK44CFZS4',
            title: 'Vongole alla marinara',
            image: picture('clams'),
            totalTime: 5400,
            activeTime: 600,
            servings: 6,
            servingsUnit: null,
            difficulty: null,
            categories: [],
            nutrition: null,
            ingredients: [
                {
                    title: '',
                    items: [
                        { ...line, name: '130 g di cipolla', alternative: null },
                        { ...line, name: '65 g di olio', alternative: null },
                    ],
                },
            ],
        };
        expect(parseOwnDetails(own)).to.deep.equal(expected);
        const listed = {
            ...own.recipeContent,
            totalTime: 5400,
            prepTime: 600,
            recipeYield: undefined,
            yield: { value: 6 },
            recipeIngredient: undefined,
            ingredients: [{ type: 'INGREDIENT', text: '130 g di cipolla' }, null, {}, { text: '65 g di olio' }],
        };
        expect(parseOwnDetails({ ...own, recipeContent: listed })).to.deep.equal(expected);
        for (const totalTime of ['PT', 'P1D', 'PT5', 'x', null, {}]) {
            const odd = { name: 'X', totalTime, ingredients: 'x', yield: 'x' };
            const parsed = parseOwnDetails({ recipeId: 'a', recipeContent: odd });
            expect(parsed.totalTime, JSON.stringify(totalTime)).to.equal(null);
            expect(parsed.ingredients).to.equal(null);
            expect(parsed.servings).to.equal(null);
        }
        for (const bad of [
            null,
            {},
            { recipeId: 'a' },
            { recipeId: 'a', recipeContent: {} },
            { recipeContent: { name: 'X' } },
        ]) {
            expect(() => parseOwnDetails(bad), JSON.stringify(bad)).to.throw(CookidooError);
        }
    });

    it('reads collections and the page count', () => {
        const custom = parseCollections(fixture('custom-collections.json'), 'customlists');
        expect(custom.collections[0]).to.deep.equal({
            id: '01JC1SRPRSW0SHE0AK8GCASABX',
            title: 'Weihnachten',
            chapters: [
                {
                    title: '',
                    recipes: [{ id: 'r907016', title: 'Mini-Pavlova mit Orangen', image: picture('pavlova') }],
                },
            ],
        });
        expect(custom.totalPages).to.equal(1);
        expect(parseCollections({ managedlists: [], page: { totalPages: 99 } }, 'managedlists').totalPages).to.equal(
            99,
        );
        expect(parseCollections({ managedlists: [] }, 'managedlists').totalPages).to.equal(null);
        expect(() => parseCollections({}, 'customlists')).to.throw(CookidooError);
    });

    it('reads subscription, models and monitored appliances', () => {
        expect(parseSubscriptions(fixture('subscriptions.json'))).to.deep.equal({
            active: true,
            level: 'PREMIUM',
            expires: Date.parse('2027-03-01T23:59:00Z'),
        });
        expect(parseSubscriptions([])).to.deep.equal({ active: false, level: null, expires: null });
        expect(parseModels(['TM7', 'TM9', 7, 'bad model'])).to.deep.equal(['TM7', 'TM9']);
        expect(parseMonitored([{ deviceId: 'abc' }, { other: 1 }, 'x'])).to.deep.equal(['abc']);
        expect(() => parseModels({})).to.throw(CookidooError);
        expect(() => parseMonitored({})).to.throw(CookidooError);
        expect(parseModels([])).to.deep.equal([]);
        expect(parseMonitored([])).to.deep.equal([]);
        expect(() => parseModels([{ model: 'TM7' }, null])).to.throw(CookidooError, 'no usable entry');
        expect(() => parseMonitored([{ id: 'abc' }, null])).to.throw(CookidooError, 'no usable entry');
    });

    it('reads serving sizes and IDs of created things', () => {
        expect(servingsOf(fixture('recipe-details.json'))).to.equal(4);
        expect(servingsOf({ servingSize: { quantity: { value: 0 } } })).to.equal(null);
        expect(servingsOf({})).to.equal(null);
        expect(createdId({ recipeId: '01K2CTJ9Y1BABRG5MXK44CFZS4' })).to.equal('01K2CTJ9Y1BABRG5MXK44CFZS4');
        expect(createdId({ content: { id: '01JC1SRPRSW0SHE0AK8GCASABX' } })).to.equal('01JC1SRPRSW0SHE0AK8GCASABX');
        expect(createdId({ data: [{ id: 'X1' }] })).to.equal('X1');
        expect(createdId(undefined)).to.equal(undefined);
    });

    it('reports entries dropped over the cap, not at the cap', () => {
        const dropped: number[] = [];
        const onDrop = (n: number): number => dropped.push(n);
        const run = (size: number): number[] => {
            const many = Array.from({ length: size }, (_, i) => ({
                id: `r${i}`,
                title: 't',
                ulid: null,
                custom: false,
            }));
            const items = parseShopping({
                recipes: [],
                additionalItems: many.map(r => ({ id: r.id, name: r.title })),
            }).items;
            shoppingValues({ items, recipes: [] }, onDrop);
            shoppingValues({ items: [], recipes: many }, onDrop);
            recipesValues(
                many.map(r => ({
                    id: r.id,
                    title: r.title,
                    totalTime: null,
                    servings: null,
                    basedOn: null,
                    image: null,
                })),
                onDrop,
            );
            calendarValues(
                many.map(r => ({ date: r.id, recipes: [] })),
                '2026-12-22',
                onDrop,
            );
            const chapterRecipes = parseCollections(
                { customlists: [{ id: 'c', chapters: [{ recipes: many }] }] },
                'customlists',
                onDrop,
            ).collections[0].chapters[0].recipes;
            const chapters = parseCollections(
                { customlists: [{ id: 'c', chapters: many.map(() => ({ recipes: [] })) }] },
                'customlists',
                onDrop,
            ).collections[0].chapters;
            expect(chapters).to.have.length(Math.min(size, MAX_ENTRIES));
            const day = parseWeek(
                {
                    myDays: [
                        {
                            dayKey: '2026-12-22',
                            recipes: many.slice(1),
                            customerRecipeIds: [many[0].id],
                        },
                    ],
                },
                new Map(),
                onDrop,
            )[0];
            expect(day.recipes).to.have.length(Math.min(size, MAX_ENTRIES));
            expect(cap(many, onDrop)).to.have.length(Math.min(size, MAX_ENTRIES));
            expect(chapterRecipes).to.have.length(Math.min(size, MAX_ENTRIES));
            return dropped.splice(0);
        };
        expect(run(MAX_ENTRIES)).to.deep.equal([]);
        expect(run(MAX_ENTRIES + 1)).to.deep.equal([1, 1, 1, 1, 1, 1, 1, 1]);
    });

    it('drops broken own recipes and ignores a link without a recipe ID', () => {
        const content = { isBasedOn: 'https://cookidoo.de/recipes/recipe/de-DE/' };
        const items = [null, { recipeId: 'a' }, { recipeContent: {} }, { recipeId: 'b', recipeContent: content }];
        expect(parseOwnRecipes({ items })).to.deep.equal([
            { id: 'b', title: 'b', totalTime: null, servings: null, basedOn: null, image: null },
        ]);
    });

    it('drops broken collections, chapters and recipes and bounds odd page counts', () => {
        const chapters = [null, 'x', { recipes: [null, 'x', {}, { id: 'r1' }] }, { recipes: 'x' }];
        const customlists = [null, { title: 'no id' }, { id: 'c', chapters }, { id: 'd', chapters: 'x' }];
        expect(parseCollections({ customlists }, 'customlists').collections).to.deep.equal([
            {
                id: 'c',
                title: 'c',
                chapters: [
                    { title: '', recipes: [{ id: 'r1', title: 'r1', image: null }] },
                    { title: '', recipes: [] },
                ],
            },
            { id: 'd', title: 'd', chapters: [] },
        ]);
        const pages = (totalPages: unknown): number =>
            pagesToRead(parseCollections({ customlists: [], page: { totalPages } }, 'customlists'), 'customlists');
        expect([0, -3, 2.7, 'many', null].map(pages)).to.deep.equal([1, 1, 2, 1, 1]);
    });

    it('prefers the active subscription and ignores an invalid expiry', () => {
        expect(() => parseSubscriptions({})).to.throw(CookidooError);
        const inactive = { active: false, subscriptionLevel: 'FREE' };
        const active = { active: true, expires: 'soon' };
        expect(parseSubscriptions([inactive, active])).to.deep.equal({ active: true, level: null, expires: null });
        expect(parseSubscriptions([inactive]).level).to.equal('FREE');
    });

    it('drops broken days and planned recipes', () => {
        const myDays = [
            null,
            { dayKey: '2026-12-22', recipes: [null, 'x', {}, { id: 'r1' }], customerRecipeIds: [null, 7, ' ', 'own'] },
        ];
        expect(parseWeek({ myDays }, new Map())[0].recipes.map(r => r.id)).to.deep.equal(['r1', 'own']);
    });

    it('finds no ID in an answer without a usable one', () => {
        expect(createdId({})).to.equal(undefined);
        expect(createdId({ data: [] })).to.equal(undefined);
        expect(createdId({ recipeId: 7, content: { id: 5 }, data: [{ id: 3 }] })).to.equal(undefined);
    });

    const item = { id: 'i', name: 'n' };
    const lists: [string, (entries: unknown[]) => unknown[], unknown, unknown][] = [
        [
            'shopping recipes',
            e => parseShopping({ recipes: e, additionalItems: [] }).recipes,
            { id: 'r', recipeIngredientGroups: [] },
            { title: 'x' },
        ],
        [
            'own shopping recipes',
            e => parseShopping({ recipes: [], customerRecipes: e, additionalItems: [] }).recipes,
            { id: 'r', recipeIngredientGroups: [] },
            null,
        ],
        ['additional items', e => parseShopping({ recipes: [], additionalItems: e }).items, item, { id: 'a' }],
        ['own recipes', e => parseOwnRecipes({ items: e }), { recipeId: 'r', recipeContent: {} }, { recipeId: 'r' }],
        [
            'collections',
            e => parseCollections({ customlists: e }, 'customlists').collections,
            { id: 'c', chapters: [] },
            {},
        ],
        [
            'week days',
            e => parseWeek({ myDays: e }, new Map()),
            { dayKey: '2026-12-22', recipes: [] },
            { dayKey: 'today' },
        ],
    ];
    for (const [name, parse, good, bad] of lists) {
        it(`keeps old states for ${name} without one usable entry`, () => {
            expect(() => parse([bad, null]))
                .to.throw(CookidooError)
                .with.property('kind', 'parse');
            expect(parse([bad, good])).to.have.length(1);
            expect(parse([])).to.deep.equal([]);
        });
    }

    it('keeps old states for subscriptions without one usable entry', () => {
        expect(() => parseSubscriptions([null, {}, { active: 'yes' }]))
            .to.throw(CookidooError)
            .with.property('kind', 'parse');
        expect(parseSubscriptions([{}, { active: true }]).active).to.equal(true);
    });

    describe('nested lists', () => {
        const shopping =
            (...groups: unknown[]) =>
            (): unknown =>
                parseShopping({
                    recipes: groups.map((recipeIngredientGroups, n) => ({ id: `r${n}`, recipeIngredientGroups })),
                    additionalItems: [],
                }).items;
        const week =
            (...days: object[]) =>
            (): unknown =>
                parseWeek({ myDays: days.map(day => ({ dayKey: '2026-12-22', ...day })) }, new Map());
        const collections =
            (...chapters: unknown[]) =>
            (): unknown =>
                parseCollections(
                    { customlists: chapters.map((c, n) => ({ id: `c${n}`, chapters: c })) },
                    'customlists',
                );
        const good = { id: 'i', ingredientNotation: 'Milch' };

        const malformed: [string, () => unknown][] = [
            ['ingredients missing in every recipe', shopping(undefined, 'x')],
            ['ingredients without one usable entry', shopping([{ id: 'i', renamed: 'Milch' }], [good])],
            ['planned recipes missing', week({}, { customerRecipeIds: [] })],
            ['planned recipes without one usable entry', week({ recipes: [{ recipe: 'r1' }] })],
            ['planned own recipes without one usable entry', week({ recipes: [], customerRecipeIds: [{ id: 'x' }] })],
            ['chapters missing in every collection', collections(undefined, {})],
            ['chapters without one usable entry', collections(['x'])],
            ['chapter recipes missing in every chapter', collections([{ title: 'a' }], [{ title: 'b' }])],
            ['chapter recipes without one usable entry', collections([{ recipes: [{ title: 'no id' }] }])],
        ];
        for (const [name, parse] of malformed) {
            it(`keeps old states for ${name}`, () => {
                expect(parse).to.throw(CookidooError).with.property('kind', 'parse');
            });
        }

        it('accepts empty lists and a single entry without its list', () => {
            expect(shopping([], [])()).to.deep.equal([]);
            expect(shopping(undefined, [good, null])()).to.have.length(1);
            expect(week({ recipes: [] })()).to.deep.equal([{ date: '2026-12-22', recipes: [] }]);
            expect(week({ customerRecipeIds: ['own'] })()).to.have.nested.property('[0].recipes.length', 1);
            expect(collections([])).to.not.throw();
            expect(collections([{ recipes: [] }])).to.not.throw();
        });
    });

    it('bounds the pages, reports the rest and needs a page count for a list with entries', () => {
        const dropped: number[] = [];
        const read = (first: object): number =>
            pagesToRead(parseCollections(first, 'customlists'), 'customlists', n => dropped.push(n));
        const customlists = [{ id: 'c', chapters: [] }];
        expect(read({ customlists, page: { totalPages: MAX_PAGES } })).to.equal(MAX_PAGES);
        expect(dropped).to.deep.equal([]);
        expect(read({ customlists, page: { totalPages: MAX_PAGES + 1 } })).to.equal(MAX_PAGES);
        expect(dropped).to.deep.equal([1]);
        expect(read({ customlists: [] })).to.equal(1);
        for (const page of [undefined, {}, { totalPages: 'many' }]) {
            expect(() => read({ customlists, page }))
                .to.throw(CookidooError)
                .with.property('kind', 'parse');
        }
    });
});

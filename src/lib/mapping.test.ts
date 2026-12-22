import { expect } from 'chai';
import { fixture } from '../../test/fakes';
import {
    MAX_ENTRIES,
    MAX_TEXT_STATE,
    calendarValues,
    cap,
    createdId,
    cutText,
    mergeWeeks,
    parseCollections,
    parseModels,
    parseMonitored,
    parseOwnRecipes,
    parseShopping,
    parseSubscriptions,
    parseWeek,
    recipesValues,
    servingsOf,
    shoppingValues,
} from './mapping';
import { CookidooError } from './util';

describe('mapping', () => {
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
            recipes: [null, { title: 'no id' }, { id: 'r1', recipeIngredientGroups: [{ id: 'x' }, 'bad'] }],
            additionalItems: [{ id: 'a' }, { name: 'b' }],
        });
        expect(s.items).to.deep.equal([]);
        expect(s.recipes).to.deep.equal([{ id: 'r1', ulid: null, title: 'r1', custom: false }]);
    });

    it('caps lists and texts', () => {
        expect(cap(Array.from({ length: 600 }, (_, i) => i))).to.have.length(MAX_ENTRIES);
        expect(cutText('x'.repeat(2500))).to.have.length(MAX_TEXT_STATE);
        expect(cutText('short')).to.equal('short');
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
                { id: 'r214846', title: 'Waffeln', totalTime: 1500, custom: false },
                { id: '01K2CTJ9Y1BABRG5MXK44CFZS4', title: 'Vongole alla marinara', totalTime: 1800, custom: true },
            ],
        });
        expect(parseWeek(fixture('week.json'), new Map())[0].recipes[1].title).to.equal(null);
        expect(() => parseWeek({}, own)).to.throw(CookidooError);
        expect(
            parseWeek({ myDays: [{ dayKey: '21.12.2026' }, { dayKey: '2026-12-22', recipes: 'x' }] }, own),
        ).to.deep.equal([{ date: '2026-12-22', recipes: [] }]);
    });

    it('merges weeks and builds today', () => {
        const a = [
            { date: '2026-12-22', recipes: [] },
            { date: '2026-12-21', recipes: [] },
        ];
        const b = [{ date: '2026-12-22', recipes: [{ id: 'r1', title: 'X', totalTime: null, custom: false }] }];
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
            },
        ]);
        expect(recipesValues([]).count).to.equal(0);
        expect(() => parseOwnRecipes({ meta: {} })).to.throw(CookidooError);
    });

    it('reads collections and bounds the page count', () => {
        const custom = parseCollections(fixture('custom-collections.json'), 'customlists');
        expect(custom.collections[0]).to.deep.equal({
            id: '01JC1SRPRSW0SHE0AK8GCASABX',
            title: 'Weihnachten',
            chapters: [{ title: '', recipes: [{ id: 'r907016', title: 'Mini-Pavlova mit Orangen' }] }],
        });
        expect(custom.totalPages).to.equal(1);
        expect(parseCollections({ managedlists: [], page: { totalPages: 99 } }, 'managedlists').totalPages).to.equal(
            20,
        );
        expect(parseCollections({ managedlists: [] }, 'managedlists').totalPages).to.equal(1);
        expect(() => parseCollections({}, 'customlists')).to.throw(CookidooError);
    });

    it('reads subscription, models and monitored appliances', () => {
        expect(parseSubscriptions(fixture('subscriptions.json'))).to.deep.equal({
            active: true,
            level: 'PREMIUM',
            expires: Date.parse('2027-03-01T23:59:00Z'),
        });
        expect(parseSubscriptions([])).to.deep.equal({ active: false, level: null, expires: null });
        expect(parseModels(['TM7', 'TM6', 7, 'bad model'])).to.deep.equal(['TM7', 'TM6']);
        expect(parseMonitored([{ deviceId: 'abc' }, { other: 1 }, 'x'])).to.deep.equal(['abc']);
        expect(() => parseModels({})).to.throw(CookidooError);
        expect(() => parseMonitored({})).to.throw(CookidooError);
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
                many.map(r => ({ id: r.id, title: r.title, totalTime: null, servings: null, basedOn: null })),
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
            expect(cap(many, onDrop)).to.have.length(Math.min(size, MAX_ENTRIES));
            expect(chapterRecipes).to.have.length(Math.min(size, MAX_ENTRIES));
            return dropped.splice(0);
        };
        expect(run(MAX_ENTRIES)).to.deep.equal([]);
        expect(run(MAX_ENTRIES + 1)).to.deep.equal([1, 1, 1, 1, 1, 1]);
    });
});

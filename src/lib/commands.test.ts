import { expect } from 'chai';
import { fakeFetch, fixture } from '../../test/fakes';
import { Api, RELS } from './api';
import {
    COMMANDS,
    CommandError,
    CommandQueue,
    areaOf,
    commandOfState,
    findItem,
    isCommand,
    messageFromState,
    parseCollection,
    parseCommand,
    parseRecipe,
    runCommand,
    type CommandResult,
} from './commands';
import { Http } from './http';
import { parseShopping } from './mapping';
import { AREAS, AREA_STATES } from './objects';

const TODAY = '2026-12-21';
const ULID = '01K2CTJ9Y1BABRG5MXK44CFZS4';

describe('commands', () => {
    it('knows exactly the command states', () => {
        const writable = AREAS.flatMap(area => AREA_STATES[area]).filter(def => def.write);
        const readOnly = ['search.recipes', 'search.suggestions', 'recipes.details'];
        expect([...COMMANDS].sort()).to.deep.equal([...writable.map(def => def.id), ...readOnly].sort());
        expect(isCommand('shoppingList.addItem')).to.equal(true);
        expect(isCommand('shoppingList.json')).to.equal(false);
        expect(isCommand('toString')).to.equal(false);
        expect(writable.map(def => commandOfState(def.id))).to.deep.equal(writable.map(def => def.id));
        expect(commandOfState('search.query')).to.equal('search.recipes');
        expect(commandOfState('search.recipes')).to.equal(undefined);
        expect(commandOfState('recipes.details')).to.equal(undefined);
        expect(commandOfState('search.suggestions')).to.equal(undefined);
        expect(commandOfState('shoppingList.json')).to.equal(undefined);
        expect(areaOf('calendar.addRecipe')).to.equal('calendar');
        expect(areaOf('search.recipes')).to.equal(undefined);
        expect(areaOf('recipes.details')).to.equal(undefined);
        expect(areaOf('search.suggestions')).to.equal(undefined);
    });

    it('accepts recipe IDs, own recipe IDs and Cookidoo URLs only', () => {
        expect(parseRecipe('r907016')).to.deep.equal({ id: 'r907016', custom: false });
        expect(parseRecipe(' r1 ')).to.deep.equal({ id: 'r1', custom: false });
        expect(parseRecipe(ULID.toLowerCase())).to.deep.equal({ id: ULID, custom: true });
        expect(parseRecipe('https://cookidoo.de/recipes/recipe/de-DE/r907016')).to.deep.equal({
            id: 'r907016',
            custom: false,
        });
        expect(parseRecipe('https://www.cookidoo.thermomix.com/recipes/recipe/en-US/r5?x=1')).to.deep.equal({
            id: 'r5',
            custom: false,
        });
        for (const bad of [
            '',
            'r',
            'r12345678901',
            'x907016',
            'https://evil.example/recipes/recipe/de-DE/r907016',
            'http://cookidoo.de/recipes/recipe/de-DE/r1',
            'https://cookidoo.de/',
            42,
            null,
        ]) {
            expect(parseRecipe(bad), String(bad)).to.equal(undefined);
        }
    });

    it('accepts collection IDs and URLs', () => {
        expect(parseCollection('col500561')).to.equal('col500561');
        expect(parseCollection('https://cookidoo.de/collection/de-DE/p/col500561')).to.equal('col500561');
        expect(parseCollection('01JC1SRPRSW0SHE0AK8GCASABX')).to.equal('01JC1SRPRSW0SHE0AK8GCASABX');
        expect(parseCollection('col')).to.equal(undefined);
        expect(parseCollection('r907016')).to.equal(undefined);
    });

    it('finds items by ID or name', () => {
        const { items } = parseShopping(fixture('shopping.json'));
        expect(findItem(items, 'milch', 'check').id).to.equal('01K2CVNM3EF659MNHP56H78SBZ');
        expect(findItem(items, '01JBS24P4DVD34T4HS2KM292VT', 'check').name).to.equal('Zucker');
        // Two "Zucker": one open ingredient, one ticked additional item; the target state decides.
        expect(findItem(items, 'Zucker', 'check').kind).to.equal('ingredient');
        expect(findItem(items, 'Zucker', 'uncheck').kind).to.equal('additional');
        expect(findItem(items, 'Zucker', 'remove').kind).to.equal('additional');
        expect(() => findItem(items, 'Eiweiß', 'remove')).to.throw(CommandError, 'not found');
        expect(() => findItem(items, 'Brot', 'check')).to.throw(CommandError, 'not found');
        const twice = [...items, { ...items[4], id: 'X2' }];
        expect(() => findItem(twice, 'Milch', 'check')).to.throw(CommandError, 'ambiguous');
        const milk = (checked: boolean): typeof items => [
            { ...items[4], id: 'A', checked },
            { ...items[4], id: 'B', checked },
        ];
        expect(() => findItem(milk(true), 'Milch', 'check')).to.throw(CommandError, 'ambiguous');
        expect(() => findItem(milk(false), 'Milch', 'uncheck')).to.throw(CommandError, 'ambiguous');
    });

    it('turns state values into messages', () => {
        expect(messageFromState('shoppingList.addItem', 'Brot')).to.deep.equal({ message: { name: 'Brot' } });
        expect(messageFromState('shoppingList.checkItem', 'Milch')).to.deep.equal({ message: { item: 'Milch' } });
        expect(messageFromState('calendar.addRecipe', 'r1')).to.deep.equal({ message: { recipe: 'r1' } });
        expect(messageFromState('calendar.addRecipe', '{"recipe":"r1","date":"2026-12-24"}')).to.deep.equal({
            message: { recipe: 'r1', date: '2026-12-24' },
        });
        expect(messageFromState('calendar.addRecipe', '{"recipe":')).to.deep.equal({ error: 'not valid JSON' });
        expect(messageFromState('collections.addRecipe', 'r1')).to.have.property('error');
        expect(messageFromState('shoppingList.clear', true)).to.deep.equal({ message: {} });
        expect(messageFromState('shoppingList.clear', false)).to.have.property('error');
        expect(messageFromState('shoppingList.addItem', 5)).to.have.property('error');
    });

    it('validates messages', () => {
        expect(parseCommand('shoppingList.addItem', { name: ' Brot ' }, TODAY)).to.deep.equal({
            command: { name: 'shoppingList.addItem', text: 'Brot' },
        });
        expect(parseCommand('shoppingList.addItem', { name: 'x'.repeat(201) }, TODAY)).to.have.property('error');
        expect(parseCommand('shoppingList.addItem', { name: '' }, TODAY)).to.have.property('error');
        expect(parseCommand('calendar.addRecipe', { recipe: 'r1' }, TODAY)).to.deep.equal({
            command: { name: 'calendar.addRecipe', recipe: { id: 'r1', custom: false }, date: TODAY },
        });
        expect(parseCommand('calendar.addRecipe', { recipe: 'r1', date: '2027-12-22' }, TODAY)).to.have.property(
            'error',
        );
        expect(parseCommand('recipes.copy', { recipe: ULID }, TODAY)).to.have.property('error');
        expect(parseCommand('search.recipes', { query: ' Suppe ' }, TODAY)).to.deep.equal({
            command: { name: 'search.recipes', query: 'Suppe' },
        });
        expect(parseCommand('search.recipes', { query: 'x'.repeat(100) }, TODAY)).to.have.property('command');
        for (const query of ['', '  ', 'x'.repeat(101), 5, null, undefined]) {
            expect(parseCommand('search.recipes', { query }, TODAY)).to.have.property('error');
        }
        expect(parseCommand('recipes.remove', { recipe: 'r1' }, TODAY)).to.have.property('error');
        expect(parseCommand('collections.create', { title: 'x'.repeat(101) }, TODAY)).to.have.property('error');
        expect(parseCommand('collections.addRecipe', { collection: ULID, recipe: 'r1' }, TODAY)).to.deep.equal({
            command: { name: 'collections.addRecipe', collection: ULID, recipe: 'r1' },
        });
        expect(parseCommand('collections.addRecipe', { collection: 'col1', recipe: 'r1' }, TODAY)).to.have.property(
            'error',
        );
        expect(parseCommand('collections.rename', { collection: ULID, title: ' Fest ' }, TODAY)).to.deep.equal({
            command: { name: 'collections.rename', collection: ULID, title: 'Fest' },
        });
        expect(parseCommand('collections.rename', { collection: 'col1', title: 'Fest' }, TODAY)).to.have.property(
            'error',
        );
        for (const title of ['', '  ', 'x'.repeat(101), 5, null, undefined]) {
            expect(parseCommand('collections.rename', { collection: ULID, title }, TODAY)).to.have.property('error');
        }
        expect(parseCommand('collections.addManaged', { collection: ULID }, TODAY)).to.have.property('error');
        expect(parseCommand('collections.remove', { collection: 'col1' }, TODAY)).to.have.property('error');
        expect(parseCommand('shoppingList.checkItem', 'Milch', TODAY)).to.have.property('error');
        expect(parseCommand('shoppingList.checkItem', null, TODAY)).to.have.property('error');
    });

    it('accepts values at the length limits and not beyond', () => {
        const accepted = (name: Parameters<typeof parseCommand>[0], message: unknown): boolean =>
            'command' in parseCommand(name, message, TODAY);
        expect(accepted('shoppingList.addItem', { name: 'x'.repeat(200) })).to.equal(true);
        expect(accepted('shoppingList.addItem', { name: 'x'.repeat(201) })).to.equal(false);
        expect(accepted('collections.create', { title: 'x'.repeat(100) })).to.equal(true);
        expect(accepted('collections.create', { title: 'x'.repeat(101) })).to.equal(false);
        expect(accepted('collections.rename', { collection: ULID, title: 'x'.repeat(100) })).to.equal(true);
        for (const name of ['shoppingList.checkItem', 'shoppingList.uncheckItem', 'shoppingList.removeItem'] as const) {
            expect(accepted(name, { item: 'x'.repeat(500) }), name).to.equal(true);
            expect(accepted(name, { item: 'x'.repeat(501) }), name).to.equal(false);
        }
        expect(parseRecipe('r1234567890')).to.deep.equal({ id: 'r1234567890', custom: false });
        expect(parseRecipe('r12345678901')).to.equal(undefined);
        expect(parseCollection('col1234567890')).to.equal('col1234567890');
        expect(parseCollection('col12345678901')).to.equal(undefined);
    });

    it('rejects IDs that could change a URL path', () => {
        const bad = [
            '.',
            '..',
            'r1/..',
            '../r1',
            'r1?x=1',
            'col1/..',
            'col1?x',
            `${ULID}/..`,
            `${ULID}?x`,
            'r%2e1',
            'https://cookidoo.de/recipes/recipe/de-DE/..',
            'https://cookidoo.de/collection/de-DE/p/%2e%2e',
        ];
        for (const id of bad) {
            expect(parseRecipe(id), id).to.equal(undefined);
            expect(parseCollection(id), id).to.equal(undefined);
            for (const name of COMMANDS) {
                if (/Recipe|recipes\./.test(name)) {
                    expect(
                        parseCommand(name, { recipe: id, collection: ULID }, TODAY),
                        `${name} ${id}`,
                    ).to.have.property('error');
                }
                if (name.startsWith('collections.') && name !== 'collections.create') {
                    expect(
                        parseCommand(name, { collection: id, recipe: 'r1' }, TODAY),
                        `${name} ${id}`,
                    ).to.have.property('error');
                }
            }
        }
    });

    it('takes search filters with and without a text and refuses unusable ones', () => {
        const search = (message: object): unknown => parseCommand('search.recipes', message, TODAY);
        const filters = { ingredients: [' Porree ', 'x'.repeat(100)], maxMinutes: 30, ownLanguage: true };
        expect(search({ query: 'Suppe', ...filters, other: 1 })).to.deep.equal({
            command: { name: 'search.recipes', query: 'Suppe', ...filters, ingredients: ['Porree', 'x'.repeat(100)] },
        });
        expect(search({ maxMinutes: 15 })).to.deep.equal({ command: { name: 'search.recipes', maxMinutes: 15 } });
        expect(search({ ingredients: Array(10).fill('a') })).to.have.property('command');
        for (const ingredients of [[], 'a', null, [''], ['a', 5], ['x'.repeat(101)], Array(11).fill('a')]) {
            expect(search({ query: 'x', ingredients }), JSON.stringify(ingredients)).to.have.property('error');
        }
        for (const maxMinutes of [0, 14, 20, 46, '30', null]) {
            expect(search({ query: 'x', maxMinutes }), String(maxMinutes)).to.deep.equal({
                error: 'invalid maxMinutes (15, 30, 45)',
            });
        }
        expect(search({ query: 'x', ownLanguage: 'true' })).to.have.property('error');
        // The language alone is no search.
        expect(search({ ownLanguage: true })).to.have.property('error');
        expect(search({ query: '', maxMinutes: 15 })).to.have.property('error');
        expect(messageFromState('search.recipes', '{"maxMinutes":15}')).to.deep.equal({ message: { maxMinutes: 15 } });
        expect(messageFromState('search.recipes', 'Suppe')).to.deep.equal({ message: { query: 'Suppe' } });
    });

    it('takes one recipe for the details', () => {
        expect(parseCommand('recipes.details', { recipe: ' r1 ' }, TODAY)).to.deep.equal({
            command: { name: 'recipes.details', recipe: { id: 'r1', custom: false } },
        });
        for (const recipe of [undefined, null, 5, '', 'col1', 'https://evil.example/r1']) {
            expect(parseCommand('recipes.details', { recipe }, TODAY)).to.deep.equal({ error: 'invalid recipe' });
        }
    });

    it('runs commands against the API', async () => {
        const f = fakeFetch(req => {
            if (req.url.endsWith('/.well-known/home')) {
                const service = new URL(req.url).pathname.replace('/.well-known/home', '').slice(1);
                const links: Record<string, { href: string }> = {};
                for (const [rel, [s, t]] of Object.entries(RELS)) {
                    if (s === service) {
                        links[rel] = {
                            href: `/${t.replace('{language}', '{lang}').replace('{day}', '{dayKey}').replace('{recipe}', '{recipeId}')}`,
                        };
                    }
                }
                return { body: { _links: links } };
            }
            if (req.url === 'https://cookidoo.de/shopping/de-DE' && req.method === 'GET') {
                return { body: fixture('shopping.json') as object };
            }
            if (req.url.includes('/recipes/recipe/de-DE/r166987')) {
                return { body: fixture('recipe-details.json') as object };
            }
            if (req.url.endsWith(`/created-recipes/de-DE/${ULID}`) && req.method === 'GET') {
                return { body: fixture('own-recipe-details.json') as object };
            }
            if (req.url === 'https://cookidoo.de/created-recipes/de-DE' && req.method === 'POST') {
                return { body: { recipeId: ULID } };
            }
            if (req.url.endsWith('/additional-items/add')) {
                return { body: { data: [{ id: 'NEWITEM' }] } };
            }
            if (req.url.endsWith('/api/custom-list') && req.method === 'POST') {
                return { body: { content: { id: 'NEWLIST' } } };
            }
            return { body: {} };
        });
        const tokens = {
            accessToken: (): Promise<string> => Promise.resolve('T'),
            renew: (): Promise<void> => Promise.resolve(),
        };
        const api = new Api(new Http(f.fetch), tokens, {
            country: 'de',
            language: 'de-DE',
            origin: 'https://cookidoo.de',
        });
        const deps = { api, now: () => 1_766_300_000_000 };
        const run = async (name: Parameters<typeof parseCommand>[0], message: unknown): Promise<CommandResult> => {
            const parsed = parseCommand(name, message, TODAY);
            if ('error' in parsed) {
                throw new Error(parsed.error);
            }
            return runCommand(parsed.command, deps);
        };
        const last = (): string => {
            const r = f.requests.at(-1);
            return `${r?.method} ${r?.url.replace('https://cookidoo.de', '')} ${r?.body}`;
        };

        await run('shoppingList.checkItem', { item: 'Milch' });
        expect(last()).to.equal(
            'POST /shopping/de-DE/additional-items/ownership/edit {"additionalItems":[{"id":"01K2CVNM3EF659MNHP56H78SBZ","isOwned":true,"ownedTimestamp":1766300000}]}',
        );
        await run('shoppingList.removeRecipe', { recipe: 'r907016' });
        expect(last()).to.equal('POST /shopping/de-DE/recipes/remove {"recipeIDs":["01JBS3P8KHNEE21AWD9SYF4Z5M"]}');
        expect(await run('recipes.copy', { recipe: 'r166987' })).to.deep.equal({ id: ULID });
        expect(last()).to.equal(
            'POST /created-recipes/de-DE {"recipeUrl":"https://cookidoo.de/recipes/recipe/de-DE/r166987","servingSize":4}',
        );
        const cookidoo = (await run('recipes.details', { recipe: 'r166987' })).recipe;
        expect(cookidoo?.title).to.equal('Spaghetti alle vongole');
        expect(cookidoo?.url).to.equal('https://cookidoo.de/recipes/recipe/de-DE/r166987');
        const own = (await run('recipes.details', { recipe: ULID })).recipe;
        expect(own?.title).to.equal('Vongole alla marinara');
        expect(own?.url).to.equal(`https://cookidoo.de/created-recipes/de-DE/${ULID}`);
        let error: unknown;
        await run('shoppingList.removeRecipe', { recipe: 'r1' }).catch((e: unknown) => (error = e));
        expect(error).to.be.instanceOf(CommandError);

        const milk = '01K2CVNM3EF659MNHP56H78SBZ';
        const sugar = '01K2CVNM3EF659MNHP56H78SC0';
        const flour = '01JBS24P4DVD34T4HS2KM292VT';
        const lists = '/organize/de-DE/api/custom-list';
        const managed = '/organize/de-DE/api/managed-list';
        const day = '/planning/de-DE/api/my-day';
        const owned = (list: string, id: string, isOwned: boolean): string =>
            JSON.stringify({ [list]: [{ id, isOwned, ownedTimestamp: 1766300000 }] });
        const table: [Parameters<typeof parseCommand>[0], unknown, string, string | undefined][] = [
            [
                'shoppingList.addItem',
                { name: 'Brot' },
                'POST /shopping/de-DE/additional-items/add {"itemsValue":["Brot"]}',
                'NEWITEM',
            ],
            [
                'shoppingList.checkItem',
                { item: flour },
                `POST /shopping/de-DE/owned-ingredients/ownership/edit ${owned('ingredients', flour, true)}`,
                flour,
            ],
            [
                'shoppingList.uncheckItem',
                { item: 'Zucker' },
                `POST /shopping/de-DE/additional-items/ownership/edit ${owned('additionalItems', sugar, false)}`,
                sugar,
            ],
            [
                'shoppingList.removeItem',
                { item: 'Milch' },
                `POST /shopping/de-DE/additional-items/remove {"additionalItemIDs":["${milk}"]}`,
                milk,
            ],
            ['shoppingList.addRecipe', { recipe: 'r1' }, 'POST /shopping/de-DE/recipes/add {"recipeIDs":["r1"]}', 'r1'],
            [
                'shoppingList.addRecipe',
                { recipe: ULID },
                `POST /shopping/de-DE/recipes/add {"recipeIDs":[{"id":"${ULID}","source":"CUSTOMER"}]}`,
                ULID,
            ],
            ['shoppingList.clear', {}, 'DELETE /shopping/de-DE ', undefined],
            ['recipes.remove', { recipe: ULID }, `DELETE /created-recipes/de-DE/${ULID} `, ULID],
            ['calendar.addRecipe', { recipe: 'r1' }, `PUT ${day} {"recipeIds":["r1"],"dayKey":"${TODAY}"}`, 'r1'],
            [
                'calendar.addRecipe',
                { recipe: ULID, date: '2026-12-24' },
                `PUT ${day} {"recipeIds":["${ULID}"],"dayKey":"2026-12-24","recipeSource":"CUSTOMER"}`,
                ULID,
            ],
            ['calendar.removeRecipe', { recipe: 'r1' }, `DELETE ${day}/${TODAY}/recipes/r1 `, 'r1'],
            [
                'calendar.removeRecipe',
                { recipe: ULID },
                `DELETE ${day}/${TODAY}/recipes/${ULID}?recipeSource=CUSTOMER `,
                ULID,
            ],
            ['collections.create', { title: 'Fest' }, `POST ${lists} {"title":"Fest"}`, 'NEWLIST'],
            ['collections.rename', { collection: ULID, title: 'Fest' }, `PUT ${lists}/${ULID} {"title":"Fest"}`, ULID],
            ['collections.remove', { collection: ULID }, `DELETE ${lists}/${ULID} `, ULID],
            [
                'collections.addRecipe',
                { collection: ULID, recipe: 'r1' },
                `PUT ${lists}/${ULID} {"recipeIds":["r1"]}`,
                ULID,
            ],
            [
                'collections.removeRecipe',
                { collection: ULID, recipe: 'r1' },
                `DELETE ${lists}/${ULID}/recipes/r1 `,
                ULID,
            ],
            ['collections.addManaged', { collection: 'col1' }, `POST ${managed} {"collectionId":"col1"}`, 'col1'],
            ['collections.removeManaged', { collection: 'col1' }, `DELETE ${managed}/col1 `, 'col1'],
        ];
        for (const [name, message, request, id] of table) {
            const result = await run(name, message);
            expect(last(), name).to.equal(request);
            expect(result.id, name).to.equal(id);
        }
    });

    it('keeps the queue running after a job that fails', async () => {
        const queue = new CommandQueue();
        let ran = false;
        queue.push(() => Promise.reject(new Error('rejected')));
        queue.push(() => {
            throw new Error('thrown');
        });
        queue.push(() => {
            ran = true;
            return Promise.resolve();
        });
        await new Promise(resolve => setImmediate(resolve));
        expect(ran).to.equal(true);
        expect(queue.size).to.equal(0);
    });

    it('drops waiting jobs on stop and lets the running one finish', async () => {
        const queue = new CommandQueue();
        const order: string[] = [];
        const dropped: string[] = [];
        const drop = (name: string) => () => void dropped.push(name);
        let release: () => void = () => undefined;
        const gate = new Promise<void>(resolve => (release = resolve));
        queue.push(async () => {
            order.push('a start');
            await gate;
            order.push('a end');
        }, drop('a'));
        for (const name of ['b', 'c']) {
            queue.push(() => {
                order.push(name);
                return Promise.resolve();
            }, drop(name));
        }
        await new Promise(resolve => setImmediate(resolve));
        let finished = false;
        const stopping = queue.stop().then(() => (finished = true));
        expect(dropped).to.deep.equal(['b', 'c']);
        await new Promise(resolve => setImmediate(resolve));
        expect(finished).to.equal(false);
        release();
        await stopping;
        await queue.stop();
        expect(dropped).to.deep.equal(['b', 'c']);
        expect(order).to.deep.equal(['a start', 'a end']);
        expect(queue.size).to.equal(0);
    });

    it('bounds the queue and runs jobs one at a time', async () => {
        const queue = new CommandQueue(2);
        const order: string[] = [];
        let release: () => void = () => undefined;
        const gate = new Promise<void>(resolve => (release = resolve));
        expect(
            queue.push(async () => {
                order.push('a start');
                await gate;
                order.push('a end');
            }),
        ).to.equal(true);
        expect(
            queue.push(() => {
                order.push('b');
                return Promise.resolve();
            }),
        ).to.equal(true);
        expect(queue.push(() => Promise.resolve())).to.equal(false);
        expect(queue.size).to.equal(2);
        release();
        await new Promise(resolve => setImmediate(resolve));
        await new Promise(resolve => setImmediate(resolve));
        expect(order).to.deep.equal(['a start', 'a end', 'b']);
        expect(queue.size).to.equal(0);
        await queue.stop();
        expect(queue.push(() => Promise.resolve())).to.equal(false);
    });
});

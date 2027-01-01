import { expect } from 'chai';
import { mock } from 'node:test';
import type { FakeReply, Route } from '../test/fakes';
import { fixture } from '../test/fakes';
import { Database, Harness, REFUSED, settle } from '../test/harness';

const MINUTE = 60_000;
const LISTS_OFF = { shoppingList: false, calendar: false, recipes: false, collections: false };
const APPLIANCE = 'appliances.22e920b2d618';

/**
 * Answers every request whose URL contains one of the parts.
 *
 * @param replies URL part and reply
 */
const on =
    (replies: Record<string, FakeReply>): Route =>
    req =>
        Object.entries(replies).find(([part]) => req.url.includes(part))?.[1];

const cookingPush = (id = '1'): { message: unknown; persistentId: string } => {
    const { data } = fixture('push-flat.json') as { data: object };
    return {
        message: { data: { ...data, staleDate: undefined, dismissalDate: undefined } },
        persistentId: id,
    };
};

/** The API refuses the token, the refresh is refused and so is the password. */
const REVOKED = {
    'cookidoo.de': { status: 401 },
    '/token-srv/': { status: 400 },
    '/login-srv/': REFUSED,
};

describe('main', () => {
    afterEach(() => {
        mock.reset();
        mock.timers.reset();
    });

    describe('polling', () => {
        it('loads every area, shows a push and cleans up on unload', async () => {
            const h = await new Harness().start();
            expect(h.problems).to.deep.equal([]);
            expect(h.val('info.connection')).to.equal(true);
            expect(h.val('info.pushConnected')).to.equal(true);
            expect(h.val('info.devices')).to.equal('TM7');
            expect(h.val('shoppingList.count')).to.equal(6);
            expect(h.db.objects.get('cookidoo.0.appliances')?.type).to.equal('folder');
            expect(h.db.objects.get(`cookidoo.0.${APPLIANCE}`)).to.have.nested.property('common.name', 'Thermomix TM7');
            h.clients[0].message(cookingPush());
            await settle();
            expect(h.val(`${APPLIANCE}.status`)).to.equal('running');
            await h.stop();
            expect(h.unloaded).to.equal(1);
            expect(h.val('info.connection')).to.equal(false);
            expect(h.val('info.pushConnected')).to.equal(false);
            expect(h.clients[0].destroyed).to.equal(true);
            expect(h.requests.at(-1)).to.include({ method: 'DELETE' });
            expect(h.requests.at(-1)?.url).to.contain('/device-token');
        });

        it('keeps polling while the connection to Google is pending', async () => {
            const h = new Harness();
            h.google = false;
            await h.start();
            expect(h.val('info.connection')).to.equal(true);
            for (let i = 0; i < 3; i++) {
                await h.advance(10 * MINUTE);
            }
            expect(h.count('GET', '/shopping/de-DE')).to.equal(4);
            expect(h.clients).to.have.length(1);
            expect(h.problems).to.have.length(1);
            expect(h.problems[0]).to.match(/^warn: Live cooking state not available: .*5228 to mtalk\.google\.com/);
            await h.stop();
            expect(h.unloaded).to.equal(1);
        });

        it('reports an unreachable push service again only after it has worked in between', async () => {
            const h = new Harness();
            h.google = false;
            const blocked = (): number => h.problems.filter(p => p.includes('mtalk.google.com')).length;
            await h.start();
            expect(blocked()).to.equal(0);
            await h.advance(10 * MINUTE);
            // Another reason in between is no success.
            h.clients[0].fail(new Error('gave up'));
            await settle();
            await h.advance(10 * MINUTE);
            await h.advance(10 * MINUTE);
            expect(h.clients).to.have.length(2);
            expect(h.problems).to.have.length(1);
            h.clients[1].connect();
            await settle();
            await h.advance(10 * MINUTE);
            expect(h.adapter.logs).to.include('info: Live cooking state available again.');
            h.clients[1].fail(new Error('gave up'));
            await h.advance(10 * MINUTE);
            expect(blocked()).to.equal(1);
            await h.advance(10 * MINUTE);
            await h.advance(10 * MINUTE);
            expect(blocked()).to.equal(2);
        });

        it('ignores a push that is delivered again after a restart', async () => {
            const h = await new Harness().start();
            h.clients[0].message(cookingPush('P1'));
            await settle();
            await h.stop();
            const again = await new Harness({}, h.db).start();
            expect(again.clients[0].seen).to.deep.equal(['P1']);
            again.clients[0].message(cookingPush('P1'));
            await settle();
            expect(again.val(`${APPLIANCE}.status`)).to.equal('stale');
            again.clients[0].message(cookingPush('P2'));
            await settle();
            expect(again.val(`${APPLIANCE}.status`)).to.equal('running');
        });

        it('starts with a damaged list of received pushes', async () => {
            const h = await new Harness().start();
            await h.stop();
            h.db.states.set('cookidoo.0.session.receivedPushes', { val: '{broken', ack: true });
            const again = await new Harness({}, h.db).start();
            expect(again.clients[0].seen).to.deep.equal([]);
            expect(again.problems).to.deep.equal([]);
        });

        it('creates at most 20 appliances, also over a restart', async () => {
            const h = await new Harness().start();
            const from = (n: number): ReturnType<typeof cookingPush> => {
                const push = cookingPush(`N${n}`);
                (push.message as { data: Record<string, unknown> }).data.deviceId = String(n)
                    .padStart(12, '0')
                    .padEnd(64, 'a');
                return push;
            };
            const devices = (run: Harness): number =>
                [...run.db.objects.values()].filter(o => o.type === 'device').length;
            for (let n = 1; n <= 19; n++) {
                h.clients[0].message(from(n));
            }
            await settle();
            expect(devices(h)).to.equal(20);
            expect(h.problems).to.deep.equal([]);
            h.clients[0].message(from(20));
            h.clients[0].message(from(21));
            await settle();
            expect(devices(h)).to.equal(20);
            expect(h.problems).to.have.length(1);
            await h.stop();
            const again = await new Harness({}, h.db).start();
            again.clients[0].message(from(22));
            again.clients[0].message({ ...from(1), persistentId: 'later' });
            await settle();
            expect(devices(again)).to.equal(20);
            expect(again.val('appliances.000000000001.status')).to.equal('running');
        });

        it('drops pushes while too many live updates wait', async () => {
            const h = await new Harness().start();
            for (let n = 0; n < 500; n++) {
                h.clients[0].message(cookingPush(`N${n}`));
            }
            const dropped = (): number => h.adapter.logs.filter(l => l.includes('too many live updates')).length;
            expect(dropped()).to.equal(400);
            await settle();
            h.clients[0].message(cookingPush('after'));
            expect(dropped()).to.equal(400);
        });

        it('warns when two appliances share an object ID, without naming the whole ID', async () => {
            const h = await new Harness().start();
            const other = cookingPush();
            const deviceId = `22e920b2d618${'0'.repeat(52)}`;
            (other.message as { data: Record<string, unknown> }).data.deviceId = deviceId;
            h.clients[0].message(other);
            await settle();
            expect(h.problems).to.have.length(1);
            expect(h.problems[0]).to.contain('22e920b2d618,').and.not.contain(deviceId);
        });

        it('backs off for 1, 2, 5 and 15 minutes and starts over after a success', async () => {
            const h = new Harness();
            const down = on({ '/shopping/de-DE': { status: 503 } });
            h.intercept = down;
            await h.start();
            let polls = 1;
            for (const minutes of [1, 2, 5, 15, 15]) {
                await h.advance(minutes * MINUTE - 1);
                expect(h.count('GET', '/shopping/de-DE'), `before ${minutes} min`).to.equal(polls);
                await h.advance(1);
                expect(h.count('GET', '/shopping/de-DE'), `after ${minutes} min`).to.equal(++polls);
            }
            expect(h.val('info.connection')).to.equal(false);
            expect(h.problems).to.have.length(1);
            h.intercept = () => undefined;
            await h.advance(15 * MINUTE);
            expect(h.val('info.connection')).to.equal(true);
            h.intercept = down;
            await h.advance(10 * MINUTE);
            expect(h.val('info.connection')).to.equal(false);
            const before = h.count('GET', '/shopping/de-DE');
            await h.advance(MINUTE);
            expect(h.count('GET', '/shopping/de-DE')).to.equal(before + 1);
        });

        it('treats a cycle in which nothing worked as an outage', async () => {
            const h = await new Harness({ live: false }).start();
            h.intercept = req => (/cookidoo\.de/.test(req.url) ? { body: '<html>' } : undefined);
            await h.advance(10 * MINUTE);
            expect(h.val('info.connection')).to.equal(false);
            expect(h.problems.filter(p => p.includes('Cookidoo not usable'))).to.have.length(1);
            expect(h.val('shoppingList.count')).to.equal(6);
            h.intercept = () => undefined;
            await h.advance(MINUTE);
            expect(h.val('info.connection')).to.equal(true);
            expect(h.adapter.logs).to.include('info: Cookidoo is usable again.');
        });

        it('sends the credentials once per cycle when the login answers nonsense', async () => {
            const h = new Harness();
            h.intercept = on({ '/token-srv/token': { body: 'nonsense' } });
            await h.start();
            expect(h.count('POST', '/login-srv/login')).to.equal(1);
            expect(h.val('info.connection')).to.equal(false);
            expect(h.problems).to.have.length(1);
            await h.advance(MINUTE);
            expect(h.count('POST', '/login-srv/login')).to.equal(2);
            await h.advance(MINUTE);
            expect(h.count('POST', '/login-srv/login')).to.equal(2);
        });

        it('discovers the endpoints once per cycle when that fails', async () => {
            const h = new Harness();
            h.intercept = on({ '/shopping/.well-known/home': { body: '<html>' } });
            await h.start();
            expect(h.count('GET', '/shopping/.well-known/home')).to.equal(1);
            expect(h.val('info.connection')).to.equal(false);
        });

        it('keeps one area with an unusable answer to itself', async () => {
            const h = new Harness();
            h.intercept = on({ '/shopping/de-DE': { body: '<html>' } });
            await h.start();
            expect(h.val('info.connection')).to.equal(true);
            expect(h.val('recipes.count')).to.equal(1);
            expect(h.problems).to.have.length(1);
        });

        it('keeps the old values when Cookidoo renames a nested list', async () => {
            const h = await new Harness().start();
            const [json, week, custom] = ['shoppingList.json', 'calendar.week', 'collections.custom'].map(id =>
                h.val(id),
            );
            const renamed = (name: string, from: string): FakeReply => ({
                body: JSON.parse(JSON.stringify(fixture(name)).replaceAll(`"${from}"`, '"renamed"')) as object,
            });
            h.intercept = on({
                '/shopping/de-DE': renamed('shopping.json', 'recipeIngredientGroups'),
                '/api/my-week/': renamed('week.json', 'recipes'),
                '/api/custom-list': renamed('custom-collections.json', 'chapters'),
            });
            await h.advance(10 * MINUTE);
            expect(h.val('shoppingList.json')).to.equal(json);
            expect(h.val('shoppingList.count')).to.equal(6);
            expect(h.val('calendar.week')).to.equal(week);
            expect(h.val('collections.custom')).to.equal(custom);
            expect(h.val('info.connection')).to.equal(true);
            expect(h.problems).to.have.length(3);
        });

        it('keeps everything else running when one link is no longer published', async () => {
            const h = new Harness();
            h.intercept = on({ '/search/.well-known/home': { body: { _links: {} } } });
            await h.start();
            expect(h.problems).to.deep.equal([]);
            expect(h.val('info.connection')).to.equal(true);
            expect(h.val('shoppingList.count')).to.equal(6);
            h.send('search.recipes', { query: 'x' });
            await settle();
            expect(h.answers).to.deep.equal([{ ok: false, error: 'Cookidoo no longer publishes search:home' }]);
            expect(h.val('info.connection')).to.equal(true);
        });

        it('reads 20 pages of collections and says how many are left out', async () => {
            const h = new Harness();
            const first = fixture('custom-collections.json') as object;
            h.intercept = on({ '/api/custom-list': { body: { ...first, page: { totalPages: 45 } } } });
            await h.start();
            expect(h.count('GET', '/api/custom-list')).to.equal(20);
            expect(h.adapter.logs).to.include('debug: Collections: 25 pages beyond the first 20 left out.');
        });

        it('loads the account after the lists and gives up only the account on a 403', async () => {
            const h = new Harness();
            h.intercept = on({ '/ownership/subscriptions': { status: 403 } });
            await h.start();
            const urls = h.requests.map(r => new URL(r.url).pathname);
            expect(urls.indexOf('/ownership/subscriptions')).to.be.greaterThan(
                urls.indexOf('/organize/de-DE/api/managed-list'),
            );
            expect(h.val('info.connection')).to.equal(true);
            expect(h.val('info.devices')).to.equal('TM7');
            expect(h.val('info.pushConnected')).to.equal(true);
            expect(h.problems).to.have.length(1);
            await h.advance(10 * MINUTE);
            expect(h.count('GET', '/shopping/de-DE')).to.equal(2);
            expect(h.problems).to.have.length(1);
        });

        it('gives up only the list that is refused with a 403 and warns once', async () => {
            const h = new Harness();
            h.intercept = on({ '/shopping/de-DE': { status: 403 } });
            await h.start();
            expect(h.val('info.connection')).to.equal(true);
            expect(h.val('recipes.count')).to.equal(1);
            expect(h.val('collections.custom')).to.be.a('string');
            expect(h.val('info.devices')).to.equal('TM7');
            expect(h.val('info.pushConnected')).to.equal(true);
            await h.advance(10 * MINUTE);
            expect(h.count('GET', '/shopping/de-DE')).to.equal(2);
            expect(h.problems).to.have.length(1);
            expect(h.problems[0]).to.contain('Shopping list not updated').and.contain('403');
        });

        it('loses only the titles when the own recipes are refused and only the week plan is on', async () => {
            const h = new Harness({ ...LISTS_OFF, calendar: true, live: false });
            h.intercept = on({ '/created-recipes/de-DE': { status: 403 } });
            await h.start();
            expect(h.val('info.connection')).to.equal(true);
            expect(h.val('calendar.week')).to.be.a('string');
            expect(h.problems).to.have.length(1);
        });

        it('backs off when every call is refused with a 403', async () => {
            const h = new Harness();
            h.intercept = req =>
                /\.well-known|\/ciam|-srv\//.test(req.url)
                    ? undefined
                    : /cookidoo/.test(req.url)
                      ? { status: 403 }
                      : undefined;
            await h.start();
            expect(h.val('info.connection')).to.equal(false);
            expect(h.problems.filter(p => p.includes('Cookidoo not usable'))).to.have.length(1);
            for (const [i, minutes] of [1, 2, 5].entries()) {
                await h.advance(minutes * MINUTE);
                expect(h.count('GET', '/shopping/de-DE')).to.equal(i + 2);
            }
        });

        for (const status of [401, 429, 503]) {
            it(`ends the cycle on a ${status} of a list`, async () => {
                const h = new Harness();
                h.intercept = on({ '/shopping/de-DE': { status } });
                await h.start();
                expect(h.val('info.connection')).to.equal(false);
                expect(h.count('GET', '/created-recipes/de-DE')).to.equal(0);
            });
        }

        for (const status of [401, 429]) {
            it(`pauses polling on a ${status} of the account data`, async () => {
                const h = new Harness();
                h.intercept = on({ '/ownership/subscriptions': { status } });
                await h.start();
                expect(h.val('shoppingList.count')).to.equal(6);
                expect(h.val('info.connection')).to.equal(false);
                await h.advance(MINUTE);
                expect(h.count('GET', '/shopping/de-DE')).to.equal(2);
            });
        }

        it('keeps the old collections when one page is broken', async () => {
            const h = await new Harness().start();
            const before = [h.val('collections.custom'), h.val('collections.managed')];
            const page = { customlists: [{ id: 'N', title: 'new', chapters: [] }], page: { totalPages: 3 } };
            h.intercept = on({ 'custom-list?page=1': { status: 404 }, 'custom-list?page=0': { body: page } });
            await h.advance(10 * MINUTE);
            expect(h.count('GET', 'custom-list?page=1')).to.equal(1);
            expect([h.val('collections.custom'), h.val('collections.managed')]).to.deep.equal(before);
            expect(h.val('info.connection')).to.equal(true);
        });

        it('does not let an older poll overwrite the refresh after a command', async () => {
            const h = await new Harness({ live: false }).start();
            const held = h.hold('GET', '/shopping/de-DE', true);
            await h.advance(10 * MINUTE);
            h.send('shoppingList.addItem', { name: 'Brot' });
            await settle();
            expect(h.val('shoppingList.count')).to.equal(7);
            held.release();
            await settle();
            expect(h.val('shoppingList.count')).to.equal(7);
        });
    });

    describe('live state', () => {
        it('keeps the lists running when the live host refuses', async () => {
            const h = new Harness();
            h.intercept = req => (req.url.endsWith('/devices') ? { status: 403 } : undefined);
            await h.start();
            expect(h.val('info.connection')).to.equal(true);
            await h.advance(10 * MINUTE);
            expect(h.count('GET', '/shopping/de-DE')).to.equal(2);
            expect(h.problems).to.have.length(1);
        });

        it('counts a registration as success when only the live area is on', async () => {
            const h = new Harness(LISTS_OFF);
            h.intercept = req => (/\/(devices|subscriptions|versions)$/.test(req.url) ? { status: 403 } : undefined);
            await h.start();
            expect(h.val('info.connection')).to.equal(true);
            await h.advance(10 * MINUTE);
            expect(h.val('info.connection')).to.equal(true);
            expect(h.problems.filter(p => p.includes('Live cooking state'))).to.have.length(1);
            expect(h.problems.filter(p => p.includes('not usable'))).to.have.length(0);
        });

        it('reconnects late when only the live area is on', async () => {
            const h = new Harness(LISTS_OFF);
            h.intercept = req => (/\/(devices|subscriptions|versions)$/.test(req.url) ? { status: 403 } : undefined);
            const held = h.hold('POST', '/device-token');
            await h.start();
            expect(h.val('info.connection')).to.equal(false);
            held.release();
            await settle();
            expect(h.val('info.connection')).to.equal(true);
        });

        it('warns once about one failure when only the live area is on', async () => {
            const h = await new Harness(LISTS_OFF).start();
            h.intercept = on({ 'vorwerk-digital.com': { status: 503 } });
            h.disconnect();
            await h.advance(10 * MINUTE);
            expect(h.val('info.connection')).to.equal(false);
            expect(h.problems).to.have.length(1);
            await h.advance(MINUTE);
            expect(h.problems).to.have.length(1);
        });

        it('writes lastUpdate after the values it describes', async () => {
            const h = await new Harness().start();
            h.adapter.writes.length = 0;
            h.clients[0].message(cookingPush());
            await settle();
            const ids = h.adapter.writes.map(([id]) => id);
            expect(ids).to.include(`${APPLIANCE}.targetTemperature`);
            expect(ids.at(-1)).to.equal(`${APPLIANCE}.lastUpdate`);
            expect(ids.filter(id => id.endsWith('.lastUpdate'))).to.have.length(1);
        });

        for (const [stored, status] of [
            ['running', 'stale'],
            ['paused', 'stale'],
            ['done', 'idle'],
            ['acknowledged', 'idle'],
        ]) {
            it(`turns a stored "${stored}" into "${status}" at the start`, async () => {
                const db = new Database();
                const first = await new Harness({}, db).start();
                first.clients[0].message(cookingPush());
                await settle();
                await first.stop();
                db.states.set(`cookidoo.0.${APPLIANCE}.status`, { val: stored, ack: true });
                const h = new Harness({}, db);
                h.intercept = req => (req.url.endsWith('/devices') ? { body: '[]' } : undefined);
                await h.start();
                expect(h.val(`${APPLIANCE}.status`)).to.equal(status);
                expect(h.val(`${APPLIANCE}.active`)).to.equal(false);
                expect(h.val(`${APPLIANCE}.recipe`)).to.equal(status === 'idle' ? null : 'Risotto alla milanese');
            });
        }
    });

    describe('commands', () => {
        it('acknowledges a successful command only and ignores acknowledged writes', async () => {
            const h = await new Harness().start();
            h.write('shoppingList.addItem', 'Brot');
            await settle();
            expect(h.db.states.get('cookidoo.0.shoppingList.addItem')).to.deep.equal({ val: 'Brot', ack: true });
            expect(h.val('shoppingList.count')).to.equal(7);
            h.write('shoppingList.checkItem', 'does not exist');
            await settle();
            expect(h.db.states.get('cookidoo.0.shoppingList.checkItem')?.ack).to.equal(false);
            expect(h.problems).to.deep.equal(['warn: Command shoppingList.checkItem failed: not found']);
            const before = h.requests.length;
            h.write('shoppingList.addItem', 'Milch', true);
            await settle();
            expect(h.requests).to.have.length(before);
        });

        it('answers recipe details without fetching a list again, also with the recipes switched off', async () => {
            const h = new Harness({ ...LISTS_OFF, live: false });
            h.intercept = on({ '/recipes/recipe/de-DE/r166987': { body: fixture('recipe-details.json') as object } });
            await h.start();
            const before = h.requests.length;
            h.send('recipes.details', { recipe: 'r166987' });
            await settle();
            const [answer] = h.answers as { ok: boolean; recipe: { title: string; url: string } }[];
            expect(answer.ok).to.equal(true);
            expect(answer.recipe.title).to.equal('Spaghetti alle vongole');
            expect(answer.recipe.url).to.equal('https://cookidoo.de/recipes/recipe/de-DE/r166987');
            expect(h.requests).to.have.length(before + 1);
            h.intercept = on({ '/recipes/recipe/de-DE/r1': { body: { id: 'r1' } } });
            h.send('recipes.details', { recipe: 'r1' });
            await settle();
            expect(h.answers[1]).to.deep.equal({ ok: false, error: 'recipe details have no ID or title' });
        });

        it('searches recipes from the state and with sendTo', async () => {
            const h = await new Harness({ shoppingList: false, recipes: false }).start();
            const before = h.requests.length;
            h.write('search.query', 'Kürbis & Suppe');
            await settle();
            expect(h.db.states.get('cookidoo.0.search.query')).to.deep.equal({ val: 'Kürbis & Suppe', ack: true });
            const hits = JSON.parse(String(h.val('search.results'))) as object[];
            expect(hits[0]).to.deep.equal({
                id: 'r100001',
                title: 'Kürbissuppe',
                totalTime: 1800,
                rating: 4.7,
                image: 'https://assets.tmecosys.com/image/upload/t_web_rdp_recipe_584x480/img/recipe/soup',
            });
            // One request: a search changes nothing, so no area is read again.
            expect(h.requests.slice(before).map(r => r.url)).to.deep.equal([
                'https://cookidoo.de/search/de-DE?query=K%C3%BCrbis+%26+Suppe&limit=20',
            ]);

            h.intercept = req => (req.url.includes('/search/de-DE?') ? { body: { data: [] } } : undefined);
            h.send('search.recipes', { query: 'nothing' });
            await settle();
            expect(h.answers).to.deep.equal([{ ok: true, recipes: [] }]);
            expect(JSON.parse(String(h.val('search.results')))).to.deep.equal(hits);
            h.write('search.query', 'nothing');
            await settle();
            expect(h.val('search.results')).to.equal('[]');
            expect(h.problems).to.deep.equal([]);
        });

        it('searches with filters, each ingredient as its own parameter', async () => {
            const h = await new Harness({ shoppingList: false, recipes: false }).start();
            const before = h.requests.length;
            const filters = '{"ingredients":["Kartoffeln","Porree"],"maxMinutes":45,"ownLanguage":true}';
            h.write('search.query', filters);
            await settle();
            expect(h.requests.slice(before).map(r => r.url)).to.deep.equal([
                'https://cookidoo.de/search/de-DE?ingredients=Kartoffeln&ingredients=Porree&totalTime=2700&languages=de&limit=20',
            ]);
            expect(h.db.states.get('cookidoo.0.search.query')).to.deep.equal({ val: filters, ack: true });
            expect(h.problems).to.deep.equal([]);
        });

        it('sends the recipes Cookidoo shows without a search, in the language of the market', async () => {
            const h = await new Harness({ shoppingList: false, recipes: false }).start();
            const before = h.requests.length;
            h.send('search.suggestions', {});
            await settle();
            expect(h.requests.slice(before).map(r => r.url)).to.deep.equal([
                'https://cookidoo.de/search/de-DE?languages=de&limit=20',
            ]);
            expect(h.answers).to.have.length(1);
            expect(h.answers[0]).to.have.property('ok', true);
            expect((h.answers[0] as unknown as { recipes: object[] }).recipes[0]).to.have.property('id', 'r100001');
            expect(h.val('search.results')).to.equal(undefined);
            expect(h.problems).to.deep.equal([]);
        });

        it('keeps the results and the query unconfirmed when the search fails', async () => {
            const h = await new Harness().start();
            h.write('search.query', 'Suppe');
            await settle();
            const results = h.val('search.results');
            h.intercept = req => (req.url.includes('/search/de-DE?') ? { body: { data: 'x' } } : undefined);
            h.write('search.query', 'Brot');
            await settle();
            h.write('search.query', '');
            await settle();
            expect(h.val('search.results')).to.equal(results);
            expect(h.db.states.get('cookidoo.0.search.query')?.ack).to.equal(false);
            expect(h.problems).to.have.length(2);
            expect(h.problems[1]).to.contain('invalid query');
        });

        it('answers unknown commands and writes the diagnostics file', async () => {
            const h = await new Harness().start();
            h.send('shoppingList.fly');
            h.send('diagnostics');
            await settle();
            expect(h.answers[0]).to.deep.equal({ ok: false, error: 'unknown command' });
            expect(h.answers[1].result).to.contain('gespeichert');
            expect(h.adapter.files['diagnostics.json']).to.contain('TM7').and.not.contain('Milch');
        });
    });

    describe('credentials', () => {
        it('stops for good when they are rejected at the start', async () => {
            const h = new Harness();
            h.intercept = on({ '/login-srv/login': REFUSED });
            await h.start();
            expect(h.problems).to.have.length(1);
            expect(h.problems[0]).to.match(/^error: .*Check email and password/);
            const before = h.requests.length;
            await h.advance(60 * MINUTE);
            h.send('shoppingList.clear');
            expect(h.answers).to.deep.equal([{ ok: false, error: 'not logged in to Cookidoo' }]);
            expect(h.requests).to.have.length(before);
        });

        it('sends them once when many commands wait', async () => {
            const h = await new Harness().start();
            const logins = h.count('POST', '/login-srv/login');
            h.intercept = on(REVOKED);
            for (let i = 0; i < 25; i++) {
                h.send('shoppingList.addItem', { name: 'Brot' });
            }
            await settle();
            expect(h.answers).to.have.length(25);
            expect(h.answers.filter(a => a.error === 'too many commands waiting')).to.have.length(5);
            expect(h.count('POST', '/login-srv/login')).to.equal(logins + 1);
            expect(h.val('info.connection')).to.equal(false);
            expect(h.val('info.pushConnected')).to.equal(false);
        });

        it('sends them once when many commands meet a failing login, and again after the wait', async () => {
            const h = await new Harness({ live: false }).start();
            const logins = h.count('POST', '/login-srv/login');
            const failing = on({ ...REVOKED, '/login-srv/': { status: 503 } });
            h.intercept = failing;
            const addItems = async (): Promise<unknown[]> => {
                const before = h.answers.length;
                for (let i = 0; i < 20; i++) {
                    h.send('shoppingList.addItem', { name: 'Brot' });
                }
                await settle();
                return h.answers.slice(before);
            };
            for (const answer of await addItems()) {
                expect(answer).to.deep.equal({ ok: false, error: 'login service answered 503' });
            }
            await addItems();
            expect(h.count('POST', '/login-srv/login')).to.equal(logins + 1);
            h.intercept = () => undefined;
            await addItems();
            expect(h.count('POST', '/login-srv/login')).to.equal(logins + 1);
            await h.advance(MINUTE);
            h.send('shoppingList.addItem', { name: 'Brot' });
            await settle();
            expect(h.answers.at(-1)?.ok).to.equal(true);
        });

        it('polls when the login may be tried again, not before', async () => {
            const h = await new Harness({ live: false }).start();
            const logins = h.count('POST', '/login-srv/login');
            h.intercept = on({ ...REVOKED, '/login-srv/': { status: 503 } });
            // Commands alone bring the wait to 5 minutes: at 6, 7 and 9 minutes, so until 14.
            for (const minutes of [6, 1, 2]) {
                await h.advance(minutes * MINUTE);
                h.send('shoppingList.addItem', { name: 'Brot' });
                await settle();
            }
            expect(h.count('POST', '/login-srv/login')).to.equal(logins + 3);
            // The poll at 10 minutes finds the login blocked and comes back at 14.
            await h.advance(MINUTE);
            expect(h.count('POST', '/login-srv/login')).to.equal(logins + 3);
            expect(h.adapter.logs.join()).to.contain('Next attempt in 4 min');
            h.intercept = () => undefined;
            await h.advance(4 * MINUTE - 1);
            expect(h.val('info.connection')).to.equal(false);
            await h.advance(1);
            expect(h.val('info.connection')).to.equal(true);
        });

        it('stops after three logins with an unknown answer', async () => {
            const h = new Harness();
            h.intercept = on({ '/token-srv/token': { body: 'nonsense' } });
            await h.start();
            await h.advance(MINUTE);
            await h.advance(2 * MINUTE);
            expect(h.count('POST', '/login-srv/login')).to.equal(3);
            expect(h.problems.at(-1)).to.match(
                /^error: Cookidoo answered three logins .* changed\. The adapter stays idle/,
            );
            const before = h.requests.length;
            await h.advance(60 * MINUTE);
            expect(h.requests).to.have.length(before);
        });

        it('sends them once when a poll is between two weeks', async () => {
            const h = await new Harness({ live: false }).start();
            const logins = h.count('POST', '/login-srv/login');
            const held = h.hold('GET', '/api/my-week/');
            await h.advance(10 * MINUTE);
            const answerWeek = h.intercept;
            h.intercept = req => (req.url.includes('/api/my-week/') ? answerWeek(req) : on(REVOKED)(req));
            await h.advance(0);
            h.expireToken();
            h.send('shoppingList.addItem', { name: 'Brot' });
            await settle();
            held.release();
            await settle();
            expect(h.count('POST', '/login-srv/login')).to.equal(logins + 1);
            expect(h.problems.filter(p => p.startsWith('error'))).to.have.length(1);
        });

        it('reuses a stored refresh token, but not after an email change', async () => {
            const db = new Database();
            await (await new Harness({}, db).start()).stop();
            const again = await new Harness({}, db).start();
            expect(again.count('POST', '/login-srv/login')).to.equal(0);
            expect(again.val('info.connection')).to.equal(true);
            await again.stop();
            const other = await new Harness({ email: 'other@example.com' }, db).start();
            expect(other.count('POST', '/login-srv/login')).to.equal(1);
            expect(other.requests.some(r => r.body.includes('grant_type=refresh_token'))).to.equal(false);
        });

        it('stays idle without a password', async () => {
            const db = new Database();
            await new Harness({}, db).start();
            db.states.set('cookidoo.0.info.pushConnected', { val: true, ack: true });
            const h = await new Harness({ password: '' }, db).start();
            expect(h.problems).to.have.length(1);
            expect(h.val('info.pushConnected')).to.equal(false);
            h.send('shoppingList.clear');
            expect(h.answers).to.deep.equal([{ ok: false, error: 'not logged in to Cookidoo' }]);
            h.send('diagnostics');
            await settle();
            expect(h.answers[1].error).to.contain('nicht bei Cookidoo angemeldet');
            await h.stop();
            expect(h.unloaded).to.equal(1);
            expect(h.requests).to.have.length(0);
        });
    });

    describe('unload', () => {
        it('during the start: nothing happens afterwards', async () => {
            // Every point between two asynchronous steps of the start, until the first request.
            for (let steps = 0; ; steps += 7) {
                const h = await new Harness().start(false);
                for (let i = 0; i < steps; i++) {
                    await Promise.resolve();
                }
                if (h.requests.length) {
                    expect(steps).to.be.greaterThan(100);
                    break;
                }
                const writes = h.adapter.writes.length;
                await h.stop();
                const late = h.adapter.writes.slice(writes).filter(([id]) => !id.startsWith('info.'));
                // A write that was already on its way cannot be called back.
                expect(late.length, `after ${steps} steps: ${late.join()}`).to.be.lessThan(2);
                expect(h.requests, `after ${steps} steps`).to.have.length(0);
                expect(h.problems, `after ${steps} steps`).to.deep.equal([]);
                expect(h.unloaded).to.equal(1);
            }
        });

        it('during the start: a failing database is not reported', async () => {
            const h = await new Harness().start(false);
            h.unload();
            h.adapter.setObjectNotExistsAsync = () => Promise.reject(new Error('DB closed'));
            h.adapter.getForeignObjectAsync = () => Promise.reject(new Error('DB closed'));
            await settle();
            expect(h.problems).to.deep.equal([]);
            expect(h.unloaded).to.equal(1);
        });

        for (const [what, method, part] of [
            ['the login page', 'GET', 'eu.login.vorwerk.com'],
            ['the login', 'POST', '/login-srv/login'],
            ['the OIDC discovery', 'GET', 'openid-configuration'],
            ['the endpoint discovery', 'GET', '/planning/.well-known/home'],
            ['the own recipes', 'GET', '/created-recipes/de-DE'],
            ['the subscription', 'GET', '/ownership/subscriptions'],
            ['the appliance list', 'GET', '.com/devices'],
        ]) {
            it(`ends the work while ${what} is held`, async () => {
                const h = new Harness();
                const held = h.hold(method, part);
                await h.start();
                expect(h.count(method, part)).to.equal(1);
                const requests = h.requests.length;
                await h.stop();
                expect(h.unloaded).to.equal(1);
                const writes = h.adapter.writes.length;
                held.release();
                await settle();
                await h.advance(20 * MINUTE);
                expect(h.requests).to.have.length(requests);
                expect(h.adapter.writes).to.have.length(writes);
                if (what === 'the subscription') {
                    expect(h.val('info.subscriptionLevel')).to.equal(undefined);
                }
                expect(h.val('info.connection')).to.equal(false);
                expect(h.problems).to.deep.equal([]);
            });
        }

        it('answers every command and does not refresh', async () => {
            const h = await new Harness().start();
            h.hold('POST', '/additional-items/add');
            for (let i = 0; i < 4; i++) {
                h.send('shoppingList.addItem', { name: `Brot ${i}` });
            }
            h.write('shoppingList.addItem', 'Milch');
            await settle();
            const reads = h.count('GET', '');
            await h.stop();
            expect(h.unloaded).to.equal(1);
            expect(h.answers).to.have.length(4);
            for (const answer of h.answers) {
                expect(answer.ok).to.equal(false);
                expect(answer.error).to.contain('adapter is stopping');
            }
            expect(h.problems).to.have.length(5);
            expect(h.count('GET', '')).to.equal(reads);
            expect(h.count('POST', '/additional-items/add')).to.equal(1);
            expect(h.count('DELETE', '/device-token')).to.equal(1);
        });

        it('ignores a push', async () => {
            const h = await new Harness().start();
            h.clients[0].message(cookingPush());
            h.unload();
            h.clients[0].message(cookingPush('2'));
            await settle();
            expect(h.val(`${APPLIANCE}.status`)).to.equal(undefined);
            expect(h.val(`${APPLIANCE}.lastUpdate`)).to.equal(undefined);
        });

        it('waits three seconds at most', async () => {
            const h = await new Harness().start();
            h.hold('DELETE', '/device-token');
            await h.stop();
            await h.advance(2999);
            expect(h.unloaded).to.equal(0);
            await h.advance(1);
            expect(h.unloaded).to.equal(1);
            await h.advance(20 * MINUTE);
            expect(h.unloaded).to.equal(1);
            expect(h.problems).to.deep.equal([]);
        });

        it('renews an expired token to unregister, without a login', async () => {
            const h = await new Harness().start();
            const logins = h.count('POST', '/login-srv/login');
            h.expireToken();
            await h.stop();
            expect(h.count('DELETE', '/device-token')).to.equal(1);
            expect(h.count('POST', '/login-srv/login')).to.equal(logins);
        });
    });

    describe('settings', () => {
        it('says that it stays idle when the settings are incomplete', async () => {
            const h = await new Harness({ email: '', password: '' }).start();
            expect(h.problems).to.have.length(2);
            h.problems.forEach(p => expect(p).to.contain('The adapter stays idle until the settings change.'));
            expect(h.requests).to.have.length(0);
        });

        it('reports a removed area only when it is gone', async () => {
            const first = await new Harness().start();
            await first.stop();
            const h = new Harness({ recipes: false, collections: false }, first.db);
            h.undeletable = ['recipes'];
            await h.start();
            expect(h.adapter.logs).to.include('info: Removed collections: switched off in the instance settings.');
            expect(h.adapter.logs.filter(l => l.includes('Removed recipes'))).to.have.length(0);
            expect(h.problems).to.have.length(1);
            expect(h.problems[0]).to.contain('recipes is switched off but could not be removed');
        });

        describe('switching an area off', () => {
            // Runs once with everything on, sets `common.custom` as admin does, then starts with `native`.
            async function restartWith(custom: Record<string, unknown>, native: object): Promise<Harness> {
                const first = await new Harness().start();
                first.clients[0].message(cookingPush());
                await settle();
                await first.stop();
                for (const [id, value] of Object.entries(custom)) {
                    const object = first.db.objects.get(`cookidoo.0.${id}`);
                    if (!object) {
                        throw new Error(`no object ${id}`);
                    }
                    object.common = { ...object.common, custom: value };
                }
                return new Harness(native, first.db).start();
            }
            const below = (h: Harness, id: string): string[] =>
                [...h.db.objects.keys()]
                    .map(key => key.slice('cookidoo.0.'.length))
                    .filter(key => key === id || key.startsWith(`${id}.`))
                    .sort();
            const HISTORY = { 'history.0': { enabled: true } };

            it('keeps states with custom settings and their parents, and deletes the rest', async () => {
                const h = await restartWith(
                    { 'shoppingList.count': HISTORY, [`${APPLIANCE}.temperature`]: HISTORY },
                    { shoppingList: false, live: false },
                );
                expect(below(h, 'shoppingList')).to.deep.equal(['shoppingList', 'shoppingList.count']);
                expect(h.val('shoppingList.count')).to.equal(6);
                expect(below(h, 'appliances')).to.deep.equal(['appliances', APPLIANCE, `${APPLIANCE}.temperature`]);
                expect(below(h, 'info.pushConnected')).to.deep.equal([]);
                expect(h.problems).to.have.length(2);
                expect(h.problems[0]).to.match(/^warn: shoppingList is switched off.*shoppingList\.count/);
                expect(h.problems[1]).to.contain(`${APPLIANCE}.temperature`);
            });

            it('deletes everything when the custom settings are empty', async () => {
                const h = await restartWith(
                    {
                        'shoppingList.count': {},
                        'shoppingList.json': { 'history.0': null },
                        'shoppingList.text': null,
                        'shoppingList.recipes': 'broken',
                    },
                    { shoppingList: false },
                );
                expect(below(h, 'shoppingList')).to.deep.equal([]);
                expect(h.problems).to.deep.equal([]);
            });

            it('creates the missing states again when the area is switched on', async () => {
                const off = await restartWith({ 'shoppingList.count': HISTORY }, { shoppingList: false });
                await off.stop();
                const h = await new Harness({}, off.db).start();
                expect(h.val('shoppingList.openCount')).to.be.a('number');
                expect(h.db.objects.get('cookidoo.0.shoppingList.count')).to.have.nested.property('common.custom');
                expect(h.problems).to.deep.equal([]);
            });

            it('refuses a kept command with a message', async () => {
                const h = await restartWith({ 'shoppingList.addItem': HISTORY }, { shoppingList: false });
                expect(h.adapter.subscribed).to.include('shoppingList.addItem');
                h.write('shoppingList.addItem', 'Milch');
                await settle();
                expect(h.problems.at(-1)).to.contain('this area is switched off in the instance settings');
                expect(h.count('POST', '/additional-items/add')).to.equal(0);
            });

            it('does not leave a kept appliance cooking', async () => {
                const h = await restartWith(
                    { [`${APPLIANCE}.status`]: HISTORY, [`${APPLIANCE}.active`]: HISTORY },
                    { live: false },
                );
                expect(h.val(`${APPLIANCE}.status`)).to.equal('stale');
                expect(h.val(`${APPLIANCE}.active`)).to.equal(false);
            });
        });
    });
});

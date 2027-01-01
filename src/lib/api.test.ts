import { expect } from 'chai';
import { mock } from 'node:test';
import { fakeFetch, type FakeReply, type Recorded, type Route } from '../../test/fakes';
import { Api, RELS, normalizeHref, type Rel } from './api';
import { Http } from './http';
import { CookidooError, isOutage } from './util';

const ORIGIN = 'https://cookidoo.de';
const LOCALE = { country: 'de', language: 'de-DE', origin: ORIGIN };
const IOT = 'https://iot-api.production-eu.cookidoo.vorwerk-digital.com';

/**
 * HAL documents as Cookidoo publishes them: absolute hrefs, its own token names, query templates.
 *
 * @param skip a rel to leave out
 */
function hal(skip?: Rel): Route {
    const theirs = (template: string): string =>
        template.replace('{language}', '{lang}').replace('{day}', '{dayKey}').replace('{recipe}', '{recipeId}');
    return req => {
        const url = new URL(req.url);
        const service = Object.values(RELS).find(([s]) => url.pathname === `/${s}/.well-known/home`)?.[0];
        if (service) {
            const links: Record<string, { href: string }> = {};
            for (const [rel, [s, template]] of Object.entries(RELS)) {
                if (s === service && rel !== skip) {
                    links[rel] = { href: `${ORIGIN}/${theirs(template)}{?page}` };
                }
            }
            return { body: { _links: links } };
        }
        if (url.pathname === '/.well-known/mobile-home') {
            return { body: { _links: { 'tmde2:rmi-config': { href: `${IOT}/` } } } };
        }
        if (url.href === `${IOT}/`) {
            return {
                body: {
                    _links: {
                        'rmi:devices': { href: `${IOT}/devices{?page}` },
                        'rmi:register-token': { href: `${IOT}/device-token` },
                        'rmi:unregister': `${IOT}/device-token`,
                    },
                },
            };
        }
        return undefined;
    };
}

/**
 * An rmi-config answer with all three links.
 *
 * @param links hrefs replacing the valid ones
 */
function rmiConfig(links: Record<string, string> = {}): FakeReply {
    const hrefs = {
        'rmi:devices': `${IOT}/devices`,
        'rmi:register-token': `${IOT}/device-token`,
        'rmi:unregister': `${IOT}/device-token`,
        ...links,
    };
    return { body: { _links: Object.fromEntries(Object.entries(hrefs).map(([rel, href]) => [rel, { href }])) } };
}

function setup(
    extra: (req: Recorded) => FakeReply | undefined = () => undefined,
    skip?: Rel,
): { api: Api; requests: Recorded[]; renewals: () => number } {
    let token = 'T1';
    let renewals = 0;
    const base = hal(skip);
    const f = fakeFetch(req => extra(req) ?? base(req));
    const tokens = {
        accessToken: (): Promise<string> => Promise.resolve(token),
        renew: (): Promise<void> => {
            renewals++;
            token = 'T2';
            return Promise.resolve();
        },
    };
    return { api: new Api(new Http(f.fetch), tokens, LOCALE), requests: f.requests, renewals: () => renewals };
}

describe('api', () => {
    it('normalizes discovered hrefs into our templates', () => {
        expect(
            normalizeHref(
                'https://cookidoo.de/organize/{lang}/api/custom-list{?page}',
                'organize/{language}/api/custom-list',
            ),
        ).to.equal('organize/{language}/api/custom-list');
        expect(
            normalizeHref(
                '/planning/{lang}/api/my-day/{dayKey}/recipes/{recipeId}',
                'planning/{language}/api/my-day/{day}/recipes/{recipe}',
            ),
        ).to.equal('planning/{language}/api/my-day/{day}/recipes/{recipe}');
        expect(normalizeHref('https://x/created-recipes/{lang}{/id}', 'created-recipes/{language}/{id}')).to.equal(
            'created-recipes/{language}/{id}',
        );
        expect(normalizeHref('/shopping/v2/{lang}', 'shopping/{language}')).to.equal('shopping/v2/{language}');
        expect(normalizeHref('/shopping/{lang}/{id}', 'shopping/{language}')).to.equal(undefined);
        expect(normalizeHref('/planning/{lang}/{recipeId}/{dayKey}', 'planning/{language}/{day}/{recipe}')).to.equal(
            undefined,
        );
        expect(normalizeHref('/x/{market}', 'x/{language}')).to.equal('x/{language}');
    });

    it('resolves paths once and fills in the language', async () => {
        const { api, requests } = setup(req =>
            req.url === `${ORIGIN}/shopping/de-DE` ? { body: { recipes: [], additionalItems: [] } } : undefined,
        );
        expect(await api.shoppingList()).to.deep.equal({ recipes: [], additionalItems: [] });
        await api.shoppingList();
        const discoveries = requests.filter(r => r.url.includes('/.well-known/home'));
        expect(discoveries).to.have.length(new Set(Object.values(RELS).map(([s]) => s)).size);
        const calls = requests.filter(r => r.url === `${ORIGIN}/shopping/de-DE`);
        expect(calls).to.have.length(2);
        expect(calls[0].headers.authorization).to.equal('Bearer T1');
        expect(calls[0].headers.accept).to.equal('application/json');
    });

    it('fails when a rel is no longer published', async () => {
        const error = await setup(undefined, 'pantry:home')
            .api.shoppingList()
            .catch((e: unknown) => e);
        expect(error).to.be.instanceOf(CookidooError).with.property('kind', 'parse');
        expect((error as Error).message).to.contain('pantry:home');
    });

    it('fails only the requests whose rel is missing, and looks for it again after an hour', async () => {
        let published = false;
        const { api, requests } = setup(
            req =>
                published && req.url.endsWith('/search/.well-known/home')
                    ? { body: { _links: { 'search:home': { href: `${ORIGIN}/search/{lang}` } } } }
                    : req.url === `${ORIGIN}/shopping/de-DE` || req.url.startsWith(`${ORIGIN}/search/de-DE`)
                      ? { body: {} }
                      : undefined,
            'search:home',
        );
        const discoveries = (): number => requests.filter(r => r.url.includes('/.well-known/home')).length;
        const search = (): Promise<unknown> => api.searchRecipes({ query: 'x' }, 1).catch((e: unknown) => e);
        mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
        try {
            expect(await api.shoppingList()).to.deep.equal({});
            const once = discoveries();
            const error = await search();
            expect(error).to.be.instanceOf(CookidooError).with.property('kind', 'parse');
            expect(isOutage(error)).to.equal(false);
            published = true;
            mock.timers.setTime(1_000_000 + 3_600_000 - 1);
            expect(await search()).to.be.instanceOf(CookidooError);
            expect(discoveries()).to.equal(once);
            mock.timers.setTime(1_000_000 + 3_600_000);
            expect(await search()).to.deep.equal({});
            expect(discoveries()).to.equal(2 * once);
        } finally {
            mock.timers.reset();
        }
    });

    it('takes a discovery without any known rel for an outage', async () => {
        const { api } = setup(req => (req.url.includes('/.well-known/home') ? { body: { _links: {} } } : undefined));
        const error = await api.shoppingList().catch((e: unknown) => e);
        expect(error).to.be.instanceOf(CookidooError).with.property('kind', 'parse');
        expect(isOutage(error)).to.equal(true);
    });

    it('fails with a request error when a discovery document is unreachable, and retries later', async () => {
        let down = true;
        const { api } = setup(req =>
            down && req.url.endsWith('/shopping/.well-known/home')
                ? { status: 503 }
                : req.url === `${ORIGIN}/shopping/de-DE`
                  ? { body: {} }
                  : undefined,
        );
        expect(await api.shoppingList().catch((e: unknown) => (e as CookidooError).kind)).to.equal('request');
        down = false;
        expect(await api.shoppingList()).to.deep.equal({});
    });

    it('renews once on 401 and repeats the call', async () => {
        let calls = 0;
        const { api, renewals } = setup(req => {
            if (req.url === `${ORIGIN}/ownership/subscriptions`) {
                calls++;
                return req.headers.authorization === 'Bearer T2' ? { body: [] } : { status: 401 };
            }
            return undefined;
        });
        expect(await api.subscriptions()).to.deep.equal([]);
        expect(calls).to.equal(2);
        expect(renewals()).to.equal(1);
    });

    it('gives up after a second 401 without leaking the token', async () => {
        const { api } = setup(req => (req.url === `${ORIGIN}/ownership/subscriptions` ? { status: 401 } : undefined));
        const error = (await api.subscriptions().catch((e: unknown) => e)) as CookidooError;
        expect(error.kind).to.equal('request');
        expect(error.status).to.equal(401);
        expect(error.message).to.not.contain('T1').and.not.contain('T2');
    });

    it('rejects an answer that is not JSON, accepts an empty one', async () => {
        const { api } = setup(req =>
            req.url === `${ORIGIN}/shopping/de-DE` && req.method === 'GET'
                ? { body: '<html>' }
                : req.method === 'DELETE'
                  ? { status: 204 }
                  : undefined,
        );
        expect(await api.shoppingList().catch((e: unknown) => (e as CookidooError).kind)).to.equal('parse');
        expect(await api.clearShoppingList()).to.equal(undefined);
    });

    it('sends the documented bodies', async () => {
        const { api, requests } = setup(req => (req.url.includes('.well-known') ? undefined : { body: {} }));
        await api.addItems(['Milch']);
        await api.setItemChecked('additional', 'I1', true, 1_766_300_000_000);
        await api.setItemChecked('ingredient', 'I2', false, 1_766_300_000_000);
        await api.addRecipeIngredients({ id: '01K2CTJ9Y1BABRG5MXK44CFZS4', custom: true });
        await api.plan('2026-12-24', { id: 'r1', custom: false });
        await api.unplan('2026-12-24', { id: '01K2CTJ9Y1BABRG5MXK44CFZS4', custom: true });
        await api.copyRecipe('r166987', 6);
        const sent = requests
            .filter(r => !r.url.includes('.well-known'))
            .map(r => `${r.method} ${r.url.replace(ORIGIN, '')} ${r.body}`);
        expect(sent).to.deep.equal([
            'POST /shopping/de-DE/additional-items/add {"itemsValue":["Milch"]}',
            'POST /shopping/de-DE/additional-items/ownership/edit {"additionalItems":[{"id":"I1","isOwned":true,"ownedTimestamp":1766300000}]}',
            'POST /shopping/de-DE/owned-ingredients/ownership/edit {"ingredients":[{"id":"I2","isOwned":false,"ownedTimestamp":1766300000}]}',
            'POST /shopping/de-DE/recipes/add {"recipeIDs":[{"id":"01K2CTJ9Y1BABRG5MXK44CFZS4","source":"CUSTOMER"}]}',
            'PUT /planning/de-DE/api/my-day {"recipeIds":["r1"],"dayKey":"2026-12-24"}',
            'DELETE /planning/de-DE/api/my-day/2026-12-24/recipes/01K2CTJ9Y1BABRG5MXK44CFZS4?recipeSource=CUSTOMER ',
            'POST /created-recipes/de-DE {"recipeUrl":"https://cookidoo.de/recipes/recipe/de-DE/r166987","servingSize":6}',
        ]);
    });

    it('encodes path values', async () => {
        const { api, requests } = setup(req => (req.url.includes('.well-known') ? undefined : { body: {} }));
        await api.removeCollection('a/b c');
        expect(requests.at(-1)?.url).to.equal(`${ORIGIN}/organize/de-DE/api/custom-list/a%2Fb%20c`);
    });

    it('resolves the remote-monitoring links once and registers a token', async () => {
        const { api, requests } = setup(req =>
            req.url.startsWith(`${IOT}/device`)
                ? { body: req.method === 'GET' ? [{ deviceId: 'abc' }] : { message: 'OK' } }
                : undefined,
        );
        expect(await api.monitoredDevices()).to.deep.equal([{ deviceId: 'abc' }]);
        await api.registerToken('FCM-1', 'APP-1');
        await api.unregisterToken('FCM-1');
        const register = requests.find(r => r.method === 'POST' && r.url === `${IOT}/device-token`);
        expect(JSON.parse(register?.body ?? '{}')).to.deep.equal({
            token: 'FCM-1',
            bundleId: 'com.vorwerk.cookidoo',
            platform: 'AN',
            mobileAppId: 'APP-1',
        });
        expect(register?.headers['rmi-api-version']).to.equal('2026-06-01');
        const unregister = requests.find(r => r.method === 'DELETE');
        expect(JSON.parse(unregister?.body ?? '{}')).to.deep.equal({ tokens: ['FCM-1'] });
        expect(requests.filter(r => r.url.endsWith('/.well-known/mobile-home'))).to.have.length(1);
    });

    it('rejects a href with a token named like an object property', () => {
        expect(normalizeHref('/x/{constructor}', 'x/{language}')).to.equal('x/{language}');
        expect(normalizeHref('/x/{toString}/{__proto__}', 'x/{language}')).to.equal(undefined);
    });

    it('follows the rmi-config link to the host the live service uses', async () => {
        const config = 'https://de.tmmobile.vorwerk-digital.com/rmi';
        const { api, requests } = setup(req => {
            if (req.url.endsWith('/.well-known/mobile-home')) {
                return { body: { _links: { 'tmde2:rmi-config': { href: config } } } };
            }
            if (req.url === config) {
                return rmiConfig();
            }
            return req.url.startsWith(`${IOT}/device`) ? { body: [] } : undefined;
        });
        expect(await api.monitoredDevices()).to.deep.equal([]);
        expect(requests.find(r => r.url === config)?.headers.authorization).to.match(/^Bearer /);
    });

    const badLinks = [
        'http://iot-api.production-eu.cookidoo.vorwerk-digital.com/SECRET',
        'https://evil.example/SECRET',
        'https://evilvorwerk-digital.com/SECRET',
        'https://de.tmmobile.vorwerk-digital.com.evil.example/SECRET',
        'https://cookidoo.de@evil.example/SECRET',
        '/relative/SECRET',
        'https://[SECRET',
        'https://user:PW@iot-api.production-eu.cookidoo.vorwerk-digital.com/x?q=SECRET',
        'https://SECRET@iot-api.production-eu.cookidoo.vorwerk-digital.com/x',
    ];

    for (const bad of badLinks) {
        it(`sends no token to a rmi-config link like ${bad}`, async () => {
            const { api, requests } = setup(req =>
                req.url.endsWith('/.well-known/mobile-home')
                    ? { body: { _links: { 'tmde2:rmi-config': { href: bad } } } }
                    : undefined,
            );
            const error = (await api.monitoredDevices().catch((e: unknown) => e)) as CookidooError;
            expect(error).to.be.instanceOf(CookidooError).with.property('kind', 'parse');
            expect(error.message).to.not.contain('SECRET');
            expect(requests).to.have.length(1);
        });

        it(`sends no token to a device link like ${bad}`, async () => {
            const { api, requests } = setup(req =>
                req.url === `${IOT}/` ? rmiConfig({ 'rmi:register-token': bad }) : undefined,
            );
            const error = (await api.registerToken('FCM-1', 'APP-1').catch((e: unknown) => e)) as CookidooError;
            expect(error).to.be.instanceOf(CookidooError).with.property('kind', 'parse');
            expect(error.message).to.not.contain('SECRET').and.not.contain('FCM-1');
            expect(requests).to.have.length(2);
        });
    }

    const broken: [string, FakeReply][] = [
        ['empty', { body: {} }],
        ['without a body', { status: 204 }],
        ['without rmi:unregister', { body: { _links: { 'rmi:devices': `${IOT}/devices` } } }],
        ['with a bad link', rmiConfig({ 'rmi:unregister': 'https://evil.example/x' })],
    ];

    for (const [name, reply] of broken) {
        it(`does not cache an rmi-config answer that is ${name}`, async () => {
            let first = true;
            const { api } = setup(req => {
                if (req.url === `${IOT}/`) {
                    const answer = first ? reply : rmiConfig();
                    first = false;
                    return answer;
                }
                return req.url === `${IOT}/devices` ? { body: [] } : undefined;
            });
            expect(await api.monitoredDevices().catch((e: unknown) => (e as CookidooError).kind)).to.equal('parse');
            expect(await api.monitoredDevices()).to.deep.equal([]);
        });
    }

    it('names rel and host of an unexpected target, without userinfo', async () => {
        const { api } = setup(req =>
            req.url === `${IOT}/` ? rmiConfig({ 'rmi:unregister': 'https://u:PW@evil.example/SECRET' }) : undefined,
        );
        const error = (await api.unregisterToken('FCM-1').catch((e: unknown) => e)) as CookidooError;
        expect(error.message).to.contain('rmi:unregister').and.contain('evil.example');
        expect(error.message).to.not.contain('PW').and.not.contain('SECRET');
    });

    it('strips the query template of all remote-monitoring links', async () => {
        const { api, requests } = setup(req =>
            req.url === `${IOT}/`
                ? rmiConfig({
                      'rmi:devices': `${IOT}/devices{?page}`,
                      'rmi:register-token': `${IOT}/register{?a}`,
                      'rmi:unregister': `${IOT}/unregister{?b}`,
                  })
                : req.url.startsWith(`${IOT}/`)
                  ? { body: {} }
                  : undefined,
        );
        await api.monitoredDevices();
        await api.registerToken('FCM-1', 'APP-1');
        await api.unregisterToken('FCM-1');
        expect(requests.slice(-3).map(r => r.url)).to.deep.equal([
            `${IOT}/devices`,
            `${IOT}/register`,
            `${IOT}/unregister`,
        ]);
    });

    const custom = '01K2CTJ9Y1BABRG5MXK44CFZS4';
    const json = 'application/json';
    const ownAccept = 'application/vnd.vorwerk.customer-recipe.full+json';
    const listAccept = 'application/vnd.vorwerk.organize.custom-list.mobile+json';
    const managedAccept = 'application/vnd.vorwerk.organize.managed-list.mobile+json';
    const endpoints: [string, (api: Api) => Promise<unknown>, string, string][] = [
        ['week', api => api.week('2026-12-24'), 'GET /planning/de-DE/api/my-week/2026-12-24 ', json],
        ['devices', api => api.devices(), 'GET /customer-devices/api/my-devices/versions ', json],
        ['ownRecipes', api => api.ownRecipes(), 'GET /created-recipes/de-DE ', ownAccept],
        [
            'custom collections',
            api => api.collections('custom', 0),
            'GET /organize/de-DE/api/custom-list?page=0 ',
            listAccept,
        ],
        [
            'managed collections',
            api => api.collections('managed', 2),
            'GET /organize/de-DE/api/managed-list?page=2 ',
            managedAccept,
        ],
        ['recipeDetails', api => api.recipeDetails('r1'), 'GET /recipes/recipe/de-DE/r1 ', json],
        ['ownRecipeDetails', api => api.ownRecipeDetails(custom), `GET /created-recipes/de-DE/${custom} `, ownAccept],
        [
            'removeItems',
            api => api.removeItems(['I1', 'I2']),
            'POST /shopping/de-DE/additional-items/remove {"additionalItemIDs":["I1","I2"]}',
            json,
        ],
        [
            'removeRecipeIngredients',
            api => api.removeRecipeIngredients('L1'),
            'POST /shopping/de-DE/recipes/remove {"recipeIDs":["L1"]}',
            json,
        ],
        ['removeOwnRecipe', api => api.removeOwnRecipe(custom), `DELETE /created-recipes/de-DE/${custom} `, json],
        [
            'createCollection',
            api => api.createCollection('Fest'),
            'POST /organize/de-DE/api/custom-list {"title":"Fest"}',
            listAccept,
        ],
        [
            'renameCollection',
            api => api.renameCollection(custom, 'Fest & mehr'),
            `PUT /organize/de-DE/api/custom-list/${custom} {"title":"Fest & mehr"}`,
            listAccept,
        ],
        [
            'addToCollection',
            api => api.addToCollection(custom, 'r1'),
            `PUT /organize/de-DE/api/custom-list/${custom} {"recipeIds":["r1"]}`,
            json,
        ],
        [
            'removeFromCollection',
            api => api.removeFromCollection(custom, 'r1'),
            `DELETE /organize/de-DE/api/custom-list/${custom}/recipes/r1 `,
            json,
        ],
        [
            'addManaged',
            api => api.addManaged('col1'),
            'POST /organize/de-DE/api/managed-list {"collectionId":"col1"}',
            managedAccept,
        ],
        [
            'removeManaged',
            api => api.removeManaged('col1'),
            'DELETE /organize/de-DE/api/managed-list/col1 ',
            managedAccept,
        ],
        [
            'plan of an own recipe',
            api => api.plan('2026-12-24', { id: custom, custom: true }),
            `PUT /planning/de-DE/api/my-day {"recipeIds":["${custom}"],"dayKey":"2026-12-24","recipeSource":"CUSTOMER"}`,
            json,
        ],
        [
            'addRecipeIngredients of a Vorwerk recipe',
            api => api.addRecipeIngredients({ id: 'r1', custom: false }),
            'POST /shopping/de-DE/recipes/add {"recipeIDs":["r1"]}',
            json,
        ],
    ];

    for (const [name, run, sent, accept] of endpoints) {
        it(`calls the endpoint of ${name}`, async () => {
            const { api, requests } = setup(req => (req.url.includes('.well-known') ? undefined : { body: {} }));
            await run(api);
            const last = requests[requests.length - 1];
            expect(`${last.method} ${last.url.replace(ORIGIN, '')} ${last.body}`).to.equal(sent);
            expect(last.headers.accept).to.equal(accept);
        });
    }

    it('asks for HAL on the remote-monitoring discovery', async () => {
        const { api, requests } = setup(req => (req.url === `${IOT}/devices` ? { body: [] } : undefined));
        await api.monitoredDevices();
        const hals = requests.filter(r => r.url.endsWith('/mobile-home') || r.url === `${IOT}/`);
        expect(hals.map(r => r.headers.accept)).to.deep.equal(
            Array(2).fill('application/vnd.vorwerk.tmde2.rhd.mobile.hal+json, application/hal+json'),
        );
    });

    const badDiscovery: [string, FakeReply, string][] = [
        ['not JSON', { body: '<html>' }, 'not JSON'],
        ['without links', { body: [] }, 'pantry:home'],
        ['changed in shape', { body: { _links: { 'pantry:home': { href: '/shopping/{lang}/{id}' } } } }, 'shape'],
    ];

    for (const [name, reply, text] of badDiscovery) {
        it(`fails on a discovery document that is ${name}`, async () => {
            const { api } = setup(req => (req.url.endsWith('/shopping/.well-known/home') ? reply : undefined));
            const error = (await api.shoppingList().catch((e: unknown) => e)) as CookidooError;
            expect(error).to.be.instanceOf(CookidooError).with.property('kind', 'parse');
            expect(error.message).to.contain(text);
        });
    }

    it('fails when mobile-home has no rmi-config', async () => {
        const { api } = setup(req => (req.url.endsWith('/mobile-home') ? { body: { _links: {} } } : undefined));
        const error = (await api.monitoredDevices().catch((e: unknown) => e)) as CookidooError;
        expect(error).to.be.instanceOf(CookidooError).with.property('kind', 'parse');
        expect(error.message).to.contain('tmde2:rmi-config');
    });
});

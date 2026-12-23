'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { finished } = require('node:stream/promises');
const { expect } = require('chai');
const { tests } = require('@iobroker/testing');

/** Object dump for `npm run pr:objects`. */
const DUMP = path.join(os.tmpdir(), 'cookidoo.0.json');
/** Requests that reached the mock. */
const LOG = path.join(os.tmpdir(), `cookidoo-mock-${process.pid}.log`);
const PRELOAD = path.join(__dirname, 'mock-preload.js');
const ADAPTER_ENV = {
    NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --require ${JSON.stringify(PRELOAD)}`.trim(),
    COOKIDOO_MOCK_LOG: LOG,
};
const NATIVE = {
    email: 'test@example.com',
    password: 'Kochtopf-4711',
    locale: 'de/de-DE',
    live: true,
    shoppingList: true,
    calendar: true,
    recipes: true,
    collections: true,
    pollMinutes: 10,
    weeksAhead: 1,
};
const APPLIANCE = 'appliances.22e920b2d618';
/** Values the mock issues or gets; none may show up in a state, an object or the log. */
const SECRETS = [
    NATIVE.password,
    NATIVE.email,
    'ACCESS-TOKEN',
    'REFRESH-TOKEN',
    'CODE-1',
    'FAKE-',
    // The appliance ID beyond the 12 characters used as object ID.
    'f361ac8d1ab97bfe',
];

/** Warnings of the two commands the tests let fail. */
const PROVOKED_WARNINGS = [
    'Command shoppingList.checkItem failed: not found',
    'Command calendar.addRecipe failed: expects an object',
    'calendar is switched off in the instance settings, but states with custom settings (e.g. history) were kept: ' +
        'calendar.today. They are no longer updated; delete them by hand if you do not need them.',
];

function requests() {
    return fs.existsSync(LOG)
        ? fs
              .readFileSync(LOG, 'utf8')
              .split('\n')
              .filter(Boolean)
              .map(line => JSON.parse(line))
        : [];
}

/**
 * Body of the only request with this method and URL end.
 *
 * @param method HTTP method
 * @param urlEnd end of the URL
 */
function sent(method, urlEnd) {
    const hits = requests().filter(r => r.method === method && r.url.endsWith(urlEnd));
    expect(hits, `${method} ${urlEnd}`).to.have.length(1);
    return hits[0].body;
}

function expectKnownRequests() {
    const unexpected = requests().filter(r => r.unexpected);
    expect(unexpected, 'requests the mock does not know').to.deep.equal([]);
}

/** Local date of tomorrow; an explicit date keeps the test independent of midnight. */
function tomorrow() {
    const d = new Date();
    d.setDate(d.getDate() + 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// Starts the adapter in a temporary ioBroker installation. The unit tests cover the adapter's own logic with
// a stubbed adapter class; this suite covers what only a real js-controller shows.
tests.integration(path.join(__dirname, '..'), {
    defineAdditionalTests({ suite }) {
        suite('against a mock Cookidoo', getHarness => {
            let harness;

            const getState = id => harness.states.getStateAsync(`cookidoo.0.${id}`);
            const getObject = id => harness.objects.getObjectAsync(`cookidoo.0.${id}`);
            const command = (id, val, ack = false) => harness.states.setStateAsync(`cookidoo.0.${id}`, { val, ack });
            const json = async id => JSON.parse((await getState(id)).val);
            // One at a time: the harness resolves every pending sendTo with the first reply.
            const sendTo = (name, message) =>
                new Promise(resolve => harness.sendTo('cookidoo.0', name, message, resolve));

            /**
             * Resolves with the state once it satisfies `test`: now, or with a later change.
             *
             * @param id state ID
             * @param test condition on the state
             * @param timeoutMs longest wait
             */
            function waitFor(id, test, timeoutMs = 15_000) {
                return new Promise((resolve, reject) => {
                    let last;
                    const finish = (settle, value) => {
                        clearTimeout(timer);
                        harness.removeListener('stateChange', onChange);
                        settle(value);
                    };
                    const check = state => {
                        last = state;
                        if (state && test(state)) {
                            finish(resolve, state);
                        }
                    };
                    const onChange = (changed, state) => changed === `cookidoo.0.${id}` && check(state);
                    const timer = setTimeout(
                        () => finish(reject, new Error(`${id} not as expected, last: ${JSON.stringify(last)}`)),
                        timeoutMs,
                    );
                    harness.on('stateChange', onChange);
                    getState(id).then(check, error => finish(reject, error));
                });
            }
            /**
             * Resolves when the adapter has printed this warning; its output arrives apart from the states.
             *
             * @param message text of the warning
             */
            const waitForWarning = message =>
                new Promise((resolve, reject) => {
                    const { stdout } = harness.adapterProcess;
                    const finish = (settle, value) => {
                        clearTimeout(timer);
                        stdout.removeListener('data', check);
                        settle(value);
                    };
                    const check = () => harness.hasLog(message, 'warn') && finish(resolve);
                    const timer = setTimeout(() => finish(reject, new Error(`no warning "${message}"`)), 15_000);
                    stdout.on('data', check);
                    check();
                });
            /**
             * Stops the adapter and waits for the rest of its output. The harness removes all listeners of the
             * process on `exit`, also one for `close`, so this listens to the streams `close` waits for.
             */
            const stopAdapter = async () => {
                const { stdout, stderr } = harness.adapterProcess;
                const signal = AbortSignal.timeout(15_000);
                await Promise.all([
                    harness.stopAdapter(),
                    finished(stdout, { writable: false, signal }),
                    finished(stderr, { writable: false, signal }),
                ]);
            };
            const ownObjects = async () => {
                const { rows } = await harness.objects.getObjectListAsync({
                    startkey: 'cookidoo.0',
                    endkey: 'cookidoo.0.\u9999',
                });
                return Object.fromEntries(rows.map(row => [row.id, row.value]));
            };
            const waitForValue = (id, val) => waitFor(id, state => state.val === val);
            const waitForLive = async () => {
                const expected = {
                    status: 'running',
                    active: true,
                    recipe: 'Risotto alla milanese',
                    recipeId: 'r123456',
                    stepNumber: 5,
                    stepTotal: 9,
                    temperature: 98,
                    targetTemperature: 100,
                };
                for (const [key, val] of Object.entries(expected)) {
                    await waitForValue(`${APPLIANCE}.${key}`, val);
                }
                await waitFor(`${APPLIANCE}.lastUpdate`, state => state.val > 0);
            };

            before(async function () {
                this.timeout(60_000);
                fs.rmSync(LOG, { force: true });
                fs.rmSync(DUMP, { force: true });
                harness = getHarness();
                await harness.changeAdapterConfig('cookidoo', { native: NATIVE });
                await harness.startAdapterAndWait(false, ADAPTER_ENV);
                await waitFor('info.connection', state => state.val === true, 30_000);
            });

            beforeEach(function () {
                // Above the 15 s of a single wait, so a failure names what was missing.
                this.currentTest?.timeout(60_000);
            });

            afterEach(expectKnownRequests);

            after(async function () {
                this.timeout(30_000);
                try {
                    // After a failure or with --grep it still runs; its last requests count as well.
                    if (harness?.isAdapterRunning() && !harness.didAdapterStop()) {
                        await stopAdapter();
                    }
                    // Names the request also when it kept the adapter from starting.
                    expectKnownRequests();
                } finally {
                    fs.rmSync(LOG, { force: true });
                }
            });

            it('logs in with the decrypted password and loads every area', async () => {
                const { native } = await harness.objects.getObjectAsync('system.adapter.cookidoo.0');
                expect(native.password, 'stored password').to.be.a('string').and.not.equal('');
                // Compared without printing either value.
                expect(native.password === NATIVE.password, 'password stored in plain text').to.equal(false);
                expect(new URLSearchParams(sent('POST', '/login-srv/login')).get('password')).to.equal(NATIVE.password);
                expect((await getState('shoppingList.text')).val).to.equal(
                    '200 g Zucker, 1 Stück Orangen, 130 g Zwiebel, Milch',
                );
                expect(await json('calendar.week')).to.have.length(2);
                expect((await getState('recipes.count')).val).to.equal(1);
                expect((await json('collections.custom'))[0].title).to.equal('Weihnachten');
                expect((await json('collections.managed'))[0].id).to.equal('col500561');
                expect((await getState('info.subscriptionLevel')).val).to.equal('PREMIUM');
                expect((await getState('info.devices')).val).to.equal('TM7');
            });

            it('creates its objects with type and role', async () => {
                expect((await getObject('shoppingList.clear')).common).to.include({
                    type: 'boolean',
                    role: 'button',
                    read: false,
                    write: true,
                });
                expect((await getObject('shoppingList.json')).common).to.include({ role: 'json', write: false });
                await waitForLive();
                expect((await getObject('appliances')).type).to.equal('folder');
                const appliance = await getObject(APPLIANCE);
                expect(appliance.type).to.equal('device');
                expect(appliance.common.name).to.equal('Thermomix TM7');
            });

            it('registers for pushes and shows the live cooking state', async () => {
                await waitForValue('info.pushConnected', true);
                await waitForLive();
                expect(JSON.parse(sent('POST', '/device-token'))).to.deep.equal({
                    token: 'FAKE-FCM-TOKEN',
                    bundleId: 'com.vorwerk.cookidoo',
                    platform: 'AN',
                    mobileAppId: (await getState('session.mobileAppId')).val,
                });
            });

            it('runs a command of every area written to a state and acknowledges it', async () => {
                const date = tomorrow();
                for (const [id, val] of [
                    ['shoppingList.addItem', 'Brot'],
                    ['calendar.addRecipe', JSON.stringify({ recipe: 'r907016', date })],
                    ['recipes.copy', 'https://cookidoo.de/recipes/recipe/de-DE/r166987'],
                    ['collections.create', 'Grillen'],
                ]) {
                    await command(id, val);
                    await waitFor(id, state => state.ack && state.val === val);
                }
                expect(sent('POST', '/additional-items/add')).to.equal('{"itemsValue":["Brot"]}');
                expect(JSON.parse(sent('PUT', '/api/my-day'))).to.deep.equal({ recipeIds: ['r907016'], dayKey: date });
                expect(JSON.parse(sent('POST', '/created-recipes/de-DE'))).to.deep.equal({
                    recipeUrl: 'https://cookidoo.de/recipes/recipe/de-DE/r166987',
                    servingSize: 4,
                });
                expect(JSON.parse(sent('POST', '/api/custom-list'))).to.deep.equal({ title: 'Grillen' });
                // The list is read again after the command.
                await waitFor('shoppingList.text', state => state.val.endsWith(', Brot'));
            });

            it('searches recipes', async () => {
                await command('search.query', 'Kürbis');
                await waitFor('search.query', state => state.ack && state.val === 'Kürbis');
                expect(JSON.parse((await getState('search.results')).val)[0].id).to.equal('r100001');
                const answer = await sendTo('search.recipes', { query: 'Kürbis' });
                expect(answer.ok).to.equal(true);
                expect(answer.recipes).to.have.length(2);
            });

            it('ignores acknowledged writes and leaves a failed command unacknowledged', async () => {
                await command('shoppingList.addItem', 'Käse', true);
                await command('shoppingList.checkItem', 'Brötchen');
                // Queued behind both, so they are done when this one is acknowledged.
                await command('collections.create', 'Backen');
                await waitFor('collections.create', state => state.ack && state.val === 'Backen');
                expect(requests().some(r => r.body?.includes('Käse'))).to.equal(false);
                expect(await getState('shoppingList.checkItem')).to.include({ val: 'Brötchen', ack: false });
                await waitForWarning('Command shoppingList.checkItem failed');
            });

            it('answers sendTo commands', async () => {
                const date = tomorrow();
                expect(await sendTo('shoppingList.checkItem', { item: 'Milch' })).to.deep.equal({
                    ok: true,
                    id: '01K2CVNM3EF659MNHP56H78SBZ',
                });
                expect(await sendTo('calendar.addRecipe', { recipe: 'r907016', date })).to.deep.equal({
                    ok: true,
                    id: 'r907016',
                });
                expect(await sendTo('recipes.copy', { recipe: 'r166987' })).to.deep.equal({
                    ok: true,
                    id: '01KAAAAAAAAAAAAAAAAAAAAAAA',
                });
                expect(await sendTo('collections.create', { title: 'Ostern' })).to.deep.equal({
                    ok: true,
                    id: '01KBBBBBBBBBBBBBBBBBBBBBBB',
                });
                expect(await sendTo('shoppingList.fly', {})).to.deep.equal({ ok: false, error: 'unknown command' });
                const refused = await sendTo('calendar.addRecipe', 'r1');
                expect(refused.ok).to.equal(false);
                expect(refused.error).to.be.a('string').and.not.equal('');
            });

            it('writes the diagnostics file without personal data', async () => {
                await waitForLive();
                expect((await sendTo('diagnostics', {})).result).to.include('cookidoo.0');
                const { file } = await harness.objects.readFile('cookidoo.0', 'diagnostics.json');
                const text = String(file);
                expect(text).to.include('Risotto');
                for (const secret of [...SECRETS, 'Milch', '4a74c102-3ee6-4bcd-9227-2c403900b8de']) {
                    expect(text, secret).to.not.include(secret);
                }

                // Everything the adapter creates at runtime exists now, also the files object `cookidoo.0`.
                const dump = await ownObjects();
                expect(dump).to.include.keys(
                    'cookidoo.0',
                    'cookidoo.0.collections.custom',
                    `cookidoo.0.${APPLIANCE}.status`,
                );
                fs.writeFileSync(DUMP, JSON.stringify(dump, null, 2));
            });

            it('stops in time, signs off and starts again with the stored session', async () => {
                await waitForLive();
                const { stopTimeout } = (await harness.objects.getObjectAsync('system.adapter.cookidoo.0')).common;
                const begin = Date.now();
                await stopAdapter();
                expect(Date.now() - begin, 'time to stop').to.be.below(stopTimeout);
                expect(harness.adapterExit, 'exit code of a requested termination').to.equal(11);
                await waitForValue('info.connection', false);
                await waitForValue('info.pushConnected', false);
                expect(requests().at(-1)).to.include({ method: 'DELETE', body: '{"tokens":["FAKE-FCM-TOKEN"]}' });

                // The harness is made for one start; forgetting the exit code allows the restart. Clearing
                // `alive` is the job of the controller, which the harness does not run.
                harness._adapterExit = undefined;
                await harness.states.setStateAsync('system.adapter.cookidoo.0.alive', { val: false, ack: true });
                const { issued } = requests().find(r => r.issued);
                expectKnownRequests();
                fs.rmSync(LOG);
                await harness.objects.extendObjectAsync('cookidoo.0.calendar.today', {
                    common: { custom: { 'history.0': { enabled: true } } },
                });
                await harness.changeAdapterConfig('cookidoo', { native: { collections: false, calendar: false } });
                await harness.startAdapterAndWait(false, { ...ADAPTER_ENV, COOKIDOO_MOCK_PUSH: 'off' });
                await waitForValue('info.connection', true);
                await waitForValue('info.pushConnected', true);

                const token = new URLSearchParams(sent('POST', '/token-srv/token'));
                expect(token.get('refresh_token')).to.equal('REFRESH-TOKEN-1');
                expect(requests().some(r => r.url?.endsWith('/login-srv/login'))).to.equal(false);
                const [client, ...others] = requests().filter(r => r.fcm);
                expect(others).to.deep.equal([]);
                expect(client.fcm).to.deep.equal(issued);
                // Cooking of the earlier run, no push since.
                await waitForValue(`${APPLIANCE}.status`, 'stale');
                await waitForValue(`${APPLIANCE}.active`, false);
                // The area was switched off.
                expect(Object.keys(await ownObjects()).filter(id => id.includes('collections'))).to.deep.equal([]);
                expect(await getState('collections.custom')).to.equal(null);
                // This one, too, but a state has custom settings.
                expect(
                    Object.keys(await ownObjects())
                        .filter(id => id.includes('.calendar'))
                        .sort(),
                ).to.deep.equal(['cookidoo.0.calendar', 'cookidoo.0.calendar.today']);
                expect((await getState('calendar.today'))?.val).to.be.a('string');
            });

            it('leaves no error in the log and no secret in log, states or objects', async () => {
                await waitFor('session.refreshToken', state => state.val);
                await waitFor('session.fcmCredentials', state => state.val);
                await waitForValue(`${APPLIANCE}.recipe`, 'Risotto alla milanese');
                // Includes the messages of the stop.
                await stopAdapter();
                const logs = harness.getLogs();
                expect(logs.filter(l => l.level === 'error')).to.deep.equal([]);
                // Stack traces and console output. The adapter prints none, so nothing is allowed here.
                expect(logs.filter(l => l.from === undefined)).to.deep.equal([]);
                const warnings = logs.filter(l => l.level === 'warn' && !PROVOKED_WARNINGS.includes(l.message));
                expect(warnings).to.deep.equal([]);

                const ids = await harness.states.getKeys('cookidoo.0.*');
                expect(ids).to.include('cookidoo.0.session.refreshToken');
                const visible = JSON.stringify([
                    logs,
                    await Promise.all(ids.map(id => harness.states.getStateAsync(id))),
                    await ownObjects(),
                ]);
                expect(visible).to.include('Risotto');
                for (const secret of SECRETS) {
                    expect(visible.includes(secret), secret).to.equal(false);
                }
            });
        });
    },
});

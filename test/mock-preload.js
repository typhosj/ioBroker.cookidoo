'use strict';

// Loaded into the adapter process by test/integration.js via NODE_OPTIONS: an in-process Cookidoo behind
// fetch and a fake FCM client. Anything else that wants to leave this machine is refused and recorded.

const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const crypto = require('node:crypto');
/** @type {any} `_load` is not part of the types. */
const Module = require('node:module');

/** Every request as one JSON line; `unexpected` marks what must not happen. */
const LOG = process.env.COOKIDOO_MOCK_LOG;
/** 'off': Cookidoo knows the push token, but the appliance is silent. */
const PUSH = process.env.COOKIDOO_MOCK_PUSH !== 'off';
const CIAM = 'https://ciam.prod.cookidoo.vorwerk-digital.com';
const ORIGIN = 'https://cookidoo.de';
const IOT = 'https://iot-api.production-eu.cookidoo.vorwerk-digital.com';
const RMI = 'https://de.tmmobile.vorwerk-digital.com';
const LOGIN_PAGE = 'https://eu.login.vorwerk.com/ciam/login';
const COPY_ID = '01KAAAAAAAAAAAAAAAAAAAAAAA';
const LIST_ID = '01KBBBBBBBBBBBBBBBBBBBBBBB';
// Joined, so that the type check of the tests does not need the build.
const { RELS } = require(path.join(__dirname, '../build/lib/api.js'));

const fixture = name => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8'));

function record(entry) {
    if (LOG) {
        fs.appendFileSync(LOG, `${JSON.stringify(entry)}\n`);
    }
}

function refuse(what) {
    record({ unexpected: what });
    throw new Error(`Not mocked: ${what}`);
}

const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
    // net.connect() hands over its normalized arguments as one array.
    const [target, second] = Array.isArray(args[0]) ? args[0] : args;
    const options = typeof target === 'object' ? target : { host: typeof second === 'string' ? second : undefined };
    const host = options.host ?? 'localhost';
    if (!options.path && !['localhost', '127.0.0.1', '::1'].includes(host)) {
        refuse(`connection to ${host}`);
    }
    return Reflect.apply(connect, this, args);
};

const shopping = fixture('shopping.json');
let receiver;
const setReceiver = client => (receiver = client);
let state = '';
let challenge = '';
let tokens = 0;
let added = 0;

function reply(status, body, headers = {}) {
    return new Response(typeof body === 'object' ? JSON.stringify(body) : body, { status, headers });
}

/**
 * Discovery document of a service, with the token names Cookidoo uses.
 *
 * @param {string} service service name
 */
function hal(service) {
    const links = {};
    for (const [rel, [owner, template]] of Object.entries(RELS)) {
        if (owner === service) {
            const theirs = template
                .replace('{language}', '{lang}')
                .replace('{day}', '{dayKey}')
                .replace('{recipe}', '{recipeId}');
            links[rel] = { href: `${ORIGIN}/${theirs}{?page}` };
        }
    }
    return { _links: links };
}

/** @type {[RegExp, () => object][]} */
const READS = [
    [/^\/shopping\/de-DE$/, () => shopping],
    [/^\/planning\/de-DE\/api\/my-week\/\d{4}-\d{2}-\d{2}$/, () => fixture('week.json')],
    [/^\/search\/de-DE$/, () => fixture('search.json')],
    [/^\/created-recipes\/de-DE$/, () => fixture('own-recipes.json')],
    [/^\/organize\/de-DE\/api\/custom-list$/, () => fixture('custom-collections.json')],
    [/^\/organize\/de-DE\/api\/managed-list$/, () => fixture('managed-collections.json')],
    [/^\/ownership\/subscriptions$/, () => fixture('subscriptions.json')],
    [/^\/customer-devices\/api\/my-devices\/versions$/, () => fixture('devices.json')],
    [/^\/recipes\/recipe\/de-DE\/r\d+$/, () => fixture('recipe-details.json')],
];

/**
 * The answer to a request, or undefined for one Cookidoo does not know.
 *
 * @param {URL} url address
 * @param {string} method HTTP method
 * @param {string} body request body
 * @param {string | null} authorization header
 */
function route(url, method, body, authorization) {
    const href = url.origin + url.pathname;
    const form = new URLSearchParams(body);

    // Login
    switch (`${method} ${href}`) {
        case `GET ${CIAM}/.well-known/openid-configuration`:
            return reply(200, {
                authorization_endpoint: `${CIAM}/authz-srv/authz`,
                token_endpoint: `${CIAM}/token-srv/token`,
            });
        case `GET ${CIAM}/authz-srv/authz`:
            state = url.searchParams.get('state') ?? '';
            challenge = url.searchParams.get('code_challenge') ?? '';
            return reply(302, undefined, { location: `${LOGIN_PAGE}?requestId=REQ-1` });
        case `GET ${LOGIN_PAGE}`:
            return reply(200, '<form><input type="hidden" name="requestId" value="REQ-1"></form>');
        case `POST ${CIAM}/login-srv/login`: {
            const ok =
                form.get('requestId') === 'REQ-1' &&
                form.get('username') === 'test@example.com' &&
                form.get('password') === 'Kochtopf-4711';
            return reply(302, undefined, { location: ok ? `${CIAM}/authz-srv/continue` : `${LOGIN_PAGE}?error=1` });
        }
        case `GET ${CIAM}/authz-srv/continue`:
            return reply(302, undefined, { location: `com.vorwerk.cookidoo://code-grant?code=CODE-1&state=${state}` });
        case `POST ${CIAM}/token-srv/token`: {
            const verifier = form.get('code_verifier') ?? '';
            const pkce = crypto.createHash('sha256').update(verifier).digest('base64url') === challenge;
            if (
                !/^REFRESH-TOKEN-\d+$/.test(form.get('refresh_token') ?? '') &&
                !(form.get('code') === 'CODE-1' && pkce)
            ) {
                return reply(400, { error: 'invalid_grant' });
            }
            tokens++;
            return reply(200, {
                access_token: `ACCESS-TOKEN-${tokens}`,
                refresh_token: `REFRESH-TOKEN-${tokens}`,
                expires_in: 43_200,
            });
        }
    }

    if (![ORIGIN, IOT, RMI].includes(url.origin)) {
        return undefined;
    }
    const p = url.pathname;
    if (method === 'GET' && url.origin === ORIGIN && p.endsWith('/.well-known/home')) {
        return reply(200, hal(p.slice(1, -'/.well-known/home'.length)));
    }

    // Everything below needs the login.
    if (authorization !== `Bearer ACCESS-TOKEN-${tokens}`) {
        return reply(401, { error: 'unauthorized' });
    }
    switch (`${method} ${href}`) {
        case `GET ${ORIGIN}/.well-known/mobile-home`:
            return reply(200, { _links: { 'tmde2:rmi-config': { href: `${RMI}/` } } });
        case `GET ${RMI}/`:
            return reply(200, {
                _links: {
                    'rmi:devices': { href: `${IOT}/devices{?page}` },
                    'rmi:register-token': { href: `${IOT}/device-token` },
                    'rmi:unregister': { href: `${IOT}/device-token` },
                },
            });
        case `GET ${IOT}/devices`:
            return reply(200, fixture('monitored.json'));
        case `POST ${IOT}/device-token`:
            if (PUSH) {
                // Cookidoo sends the current cook state to a token it knows.
                setImmediate(() => receiver?.push());
            }
            return reply(200, { message: 'OK' });
        case `DELETE ${IOT}/device-token`:
            return reply(200, { message: 'OK' });
        case `POST ${ORIGIN}/shopping/de-DE/additional-items/add`:
            for (const name of JSON.parse(body).itemsValue) {
                shopping.additionalItems.push({ id: `ADDED-${++added}`, name, isOwned: false });
            }
            return reply(200, { data: [{ id: `ADDED-${added}` }] });
        case `POST ${ORIGIN}/shopping/de-DE/additional-items/ownership/edit`:
        case `PUT ${ORIGIN}/planning/de-DE/api/my-day`:
            return reply(200, {});
        case `POST ${ORIGIN}/created-recipes/de-DE`:
            return reply(200, { recipeId: COPY_ID });
        case `POST ${ORIGIN}/organize/de-DE/api/custom-list`:
            return reply(200, { content: { id: LIST_ID } });
    }
    const read = method === 'GET' && url.origin === ORIGIN && READS.find(([pattern]) => pattern.test(p));
    return read ? reply(200, read[1]()) : undefined;
}

globalThis.fetch = async (input, init = {}) => {
    init.signal?.throwIfAborted();
    const url = new URL(input);
    const method = init.method ?? 'GET';
    const body = String(init.body ?? '');
    record({ method, url: url.origin + url.pathname, body });
    return (
        route(url, method, body, new Headers(init.headers).get('authorization')) ??
        refuse(`${method} ${url.origin}${url.pathname}`)
    );
};

/** Fake of the push-receiver library with the members push.ts uses, in the order of the real class. */
class FakeReceiver {
    constructor(config) {
        this.credentials = config.credentials;
        this.fcmToken = config.credentials?.fcm.token ?? '';
        this.events = {};
        this.whenReady = Promise.resolve();
        record({ fcm: config.credentials ?? 'new' });
        setReceiver(this);
    }
    onNotification(listener) {
        this.notify = listener;
        return () => undefined;
    }
    onCredentialsChanged(listener) {
        this.changed = listener;
        return () => undefined;
    }
    on(event, listener) {
        this.events[event] = listener;
        return () => undefined;
    }
    async registerIfNeeded() {
        if (!this.credentials) {
            const newCredentials = {
                gcm: {
                    androidId: '1234567890',
                    securityToken: 'FAKE-GCM-TOKEN',
                    token: 'FAKE-GCM-REGISTRATION',
                    appId: 'FAKE-APP-ID',
                },
                fcm: {
                    token: 'FAKE-FCM-TOKEN',
                    installation: {
                        token: 'FAKE-INSTALLATION-TOKEN',
                        createdAt: Date.now(),
                        expiresIn: 604_800_000,
                        refreshToken: 'FAKE-INSTALLATION-REFRESH',
                        fid: 'FAKE-FID',
                    },
                },
                keys: { privateKey: 'FAKE-PRIVATE-KEY', publicKey: 'FAKE-PUBLIC-KEY', authSecret: 'FAKE-AUTH-SECRET' },
                // The real class compares this as JSON text, with its defaults.
                config: { bundleId: 'receiver.push.com', projectId: 'cookidoo-app', vapidKey: '' },
            };
            record({ issued: newCredentials });
            // Like the real class: the event comes before the token changes.
            this.changed?.({ newCredentials });
            this.credentials = newCredentials;
            this.fcmToken = newCredentials.fcm.token;
        }
    }
    connect = async () => {
        await this.registerIfNeeded();
        this.events.ON_CONNECT?.();
    };
    destroy = () => {
        this.notify = undefined;
    };
    push() {
        const at = offset => new Date(Date.now() + offset).toISOString();
        const data = {
            ...fixture('push-flat.json').data,
            completedDate: at(600_000),
            staleDate: at(3_600_000),
            dismissalDate: at(7_200_000),
        };
        this.notify?.({ message: { data }, persistentId: crypto.randomUUID() });
    }
}

const load = Module._load;
Module._load = function (request, parent, isMain) {
    if (request === '@eneris/push-receiver') {
        return { PushReceiver: FakeReceiver };
    }
    return load.call(this, request, parent, isMain);
};

import { createHash } from 'node:crypto';
import { expect } from 'chai';
import { fakeFetch, type FakeReply, type Route } from '../../test/fakes';
import { Auth, BROWSER_UA, CIAM, extractRequestId, pkcePair, type Tokens } from './auth';
import { Http } from './http';
import { CookidooError } from './util';

const LOCALE = { country: 'de', language: 'de-DE', origin: 'https://cookidoo.de' };
const CFG = { email: 'cook@example.org', password: 'secret', locale: LOCALE };

interface CiamOptions {
    refreshStatus?: number;
    loginStatus?: number;
    exchangeStatus?: number;
    authorizeStatus?: number;
    wrongState?: boolean;
    loginReply?: (state: string) => FakeReply;
}

function fakeCiam(options: CiamOptions = {}): ReturnType<typeof fakeFetch> {
    let state = '';
    let challenge = '';
    let n = 0;
    const tokens = (): object => {
        n++;
        return { access_token: `A${n}`, refresh_token: `R${n}`, expires_in: 3600 };
    };
    const route: Route = (req): FakeReply | undefined => {
        const url = new URL(req.url);
        if (url.href === `${CIAM}/.well-known/openid-configuration`) {
            return {
                body: { authorization_endpoint: `${CIAM}/authz-srv/authz`, token_endpoint: `${CIAM}/token-srv/token` },
            };
        }
        if (url.pathname === '/authz-srv/authz') {
            if (options.authorizeStatus) {
                return { status: options.authorizeStatus };
            }
            state = url.searchParams.get('state') ?? '';
            challenge = url.searchParams.get('code_challenge') ?? '';
            return {
                status: 302,
                headers: {
                    location: 'https://eu.login.vorwerk.com/ciam/login?requestId=REQ-1',
                    'set-cookie': 'cidaas_sid=s1; Path=/',
                },
            };
        }
        if (url.host === 'eu.login.vorwerk.com') {
            return { body: '<form><input type="hidden" name="requestId" value="REQ-1"></form>' };
        }
        if (url.pathname === '/login-srv/login') {
            if (options.loginReply) {
                return options.loginReply(state);
            }
            if (options.loginStatus) {
                return { status: options.loginStatus };
            }
            const form = new URLSearchParams(req.body);
            const good =
                form.get('requestId') === 'REQ-1' &&
                form.get('username') === CFG.email &&
                form.get('password') === CFG.password;
            const location = good
                ? `${CIAM}/authz-srv/continue`
                : 'https://eu.login.vorwerk.com/ciam/login?requestId=REQ-1&error=1';
            return { status: 302, headers: { location } };
        }
        if (url.pathname === '/authz-srv/continue') {
            const sent = options.wrongState ? 'other' : state;
            return {
                status: 302,
                headers: { location: `com.vorwerk.cookidoo://code-grant?code=CODE-1&state=${sent}` },
            };
        }
        if (url.pathname === '/token-srv/token') {
            const form = new URLSearchParams(req.body);
            if (form.get('grant_type') === 'authorization_code') {
                if (options.exchangeStatus) {
                    return { status: options.exchangeStatus };
                }
                const verifier = form.get('code_verifier') ?? '';
                const ok =
                    form.get('code') === 'CODE-1' &&
                    createHash('sha256').update(verifier).digest('base64url') === challenge;
                return ok ? { body: tokens() } : { status: 400 };
            }
            if (form.get('grant_type') === 'refresh_token') {
                return options.refreshStatus ? { status: options.refreshStatus } : { body: tokens() };
            }
        }
        return undefined;
    };
    return fakeFetch(route);
}

async function failure(promise: Promise<unknown>): Promise<CookidooError> {
    const error = await promise.then(
        () => undefined,
        (e: unknown) => e,
    );
    expect(error).to.be.instanceOf(CookidooError);
    return error as CookidooError;
}

function lastTokenForm(f: ReturnType<typeof fakeFetch>): Record<string, string> {
    const last = f.requests.filter(r => r.url.endsWith('/token-srv/token')).pop();
    return Object.fromEntries(new URLSearchParams(last?.body));
}

describe('auth', () => {
    it('builds an S256 PKCE pair', () => {
        const { verifier, challenge } = pkcePair();
        expect(verifier).to.match(/^[A-Za-z0-9_-]{64}$/);
        expect(challenge).to.equal(createHash('sha256').update(verifier).digest('base64url'));
        expect(pkcePair().verifier).to.not.equal(verifier);
    });

    it('extracts exactly one requestId', () => {
        expect(extractRequestId('<input type="hidden" name="requestId" value="a-1">')).to.equal('a-1');
        expect(extractRequestId("<input value='b-2' name='requestId' type='hidden'>")).to.equal('b-2');
        expect(extractRequestId('<input name="requestId" value="c"><input name="requestId" value="c">')).to.equal('c');
        expect(() => extractRequestId('<form></form>')).to.throw(CookidooError, 'no requestId');
        expect(() => extractRequestId('<input name="requestId" value="a"><input name="requestId" value="b">')).to.throw(
            CookidooError,
            'several',
        );
    });

    it('logs in with code and PKCE, keeps the CIAM cookie and reports the tokens', async () => {
        const f = fakeCiam();
        const seen: Tokens[] = [];
        const auth = new Auth(new Http(f.fetch), CFG, () => 0);
        auth.onTokens = t => seen.push(t);
        expect(await auth.accessToken()).to.equal('A1');
        expect(seen).to.deep.equal([{ accessToken: 'A1', refreshToken: 'R1', expiresAt: 3_600_000 }]);
        const post = f.requests.find(r => r.url.endsWith('/login-srv/login'));
        expect(post?.headers.cookie).to.equal('cidaas_sid=s1');
        expect(post?.headers['user-agent']).to.equal(BROWSER_UA);
        for (const r of f.requests) {
            expect(r.url).to.not.contain('secret').and.not.contain('cook%40example');
        }
        const authorize = new URL(f.requests.find(r => r.url.includes('/authz-srv/authz'))?.url ?? '');
        expect(authorize.searchParams.get('market')).to.equal('de');
        expect(authorize.searchParams.get('ui_locales')).to.equal('de-DE');
        expect(authorize.searchParams.get('client_id')).to.equal('mobile-android');
    });

    it('stops on rejected credentials without asking for tokens', async () => {
        const f = fakeCiam();
        const error = await failure(new Auth(new Http(f.fetch), { ...CFG, password: 'wrong' }).accessToken());
        expect(error.kind).to.equal('auth');
        expect(f.requests.some(r => r.url.includes('/token-srv/'))).to.equal(false);
    });

    it('treats an error status of the login service as a request error', async () => {
        expect(
            (await failure(new Auth(new Http(fakeCiam({ loginStatus: 503 }).fetch), CFG).accessToken())).kind,
        ).to.equal('request');
    });

    it('treats a Cloudflare 403 on the login page as a request error', async () => {
        const error = await failure(new Auth(new Http(fakeCiam({ authorizeStatus: 403 }).fetch), CFG).accessToken());
        expect(error.kind).to.equal('request');
        expect(error.status).to.equal(403);
    });

    it('rejects a code with the wrong state', async () => {
        expect(
            (await failure(new Auth(new Http(fakeCiam({ wrongState: true }).fetch), CFG).accessToken())).kind,
        ).to.equal('parse');
    });

    it('refreshes a restored token without logging in', async () => {
        const f = fakeCiam();
        const auth = new Auth(new Http(f.fetch), CFG, () => 0);
        auth.restore('R0');
        expect(await auth.accessToken()).to.equal('A1');
        const refresh = f.requests.find(r => r.url.endsWith('/token-srv/token'));
        expect(new URLSearchParams(refresh?.body).get('refresh_token')).to.equal('R0');
        expect(f.requests.some(r => r.url.includes('/authz-srv/authz'))).to.equal(false);
    });

    it('logs in when the refresh is refused', async () => {
        const f = fakeCiam({ refreshStatus: 400 });
        const auth = new Auth(new Http(f.fetch), CFG, () => 0);
        auth.restore('R0');
        expect(await auth.accessToken()).to.equal('A1');
        expect(f.requests.some(r => r.url.includes('/login-srv/login'))).to.equal(true);
    });

    it('does not log in when the refresh fails for a server error', async () => {
        const f = fakeCiam({ refreshStatus: 503 });
        const auth = new Auth(new Http(f.fetch), CFG, () => 0);
        auth.restore('R0');
        expect((await failure(auth.accessToken())).kind).to.equal('request');
        expect(f.requests.some(r => r.url.includes('/login-srv/login'))).to.equal(false);
    });

    it('runs one renewal for parallel callers', async () => {
        const f = fakeCiam();
        const auth = new Auth(new Http(f.fetch), CFG, () => 0);
        auth.restore('R0');
        expect(await Promise.all([auth.accessToken(), auth.accessToken()])).to.deep.equal(['A1', 'A1']);
        expect(f.requests.filter(r => r.url.endsWith('/token-srv/token'))).to.have.length(1);
    });

    it('refreshes five minutes before expiry, not earlier', async () => {
        let now = 0;
        const f = fakeCiam();
        const auth = new Auth(new Http(f.fetch), CFG, () => now);
        await auth.accessToken();
        now = 3_600_000 - 301_000;
        expect(await auth.accessToken()).to.equal('A1');
        now = 3_600_000 - 299_000;
        expect(await auth.accessToken()).to.equal('A2');
        expect(lastTokenForm(f)).to.include({ grant_type: 'refresh_token', refresh_token: 'R1' });
    });

    it('renew() forces a refresh', async () => {
        const f = fakeCiam();
        const auth = new Auth(new Http(f.fetch), CFG, () => 0);
        await auth.accessToken();
        await auth.renew();
        expect(await auth.accessToken()).to.equal('A2');
        expect(lastTokenForm(f)).to.include({ grant_type: 'refresh_token', refresh_token: 'R1' });
        await auth.renew();
        expect(lastTokenForm(f)).to.include({ grant_type: 'refresh_token', refresh_token: 'R2' });
    });

    it('rejects a malformed discovery document', async () => {
        for (const body of ['', 'null', '[]', '{"authorization_endpoint":"x"}']) {
            const f = fakeFetch(() => ({ body }));
            expect((await failure(new Auth(new Http(f.fetch), CFG).accessToken())).kind).to.equal('parse');
        }
    });

    it('rejects malformed token answers and defaults a bad expires_in', async () => {
        const refreshed = (body: string): Auth => {
            const f = fakeFetch(req =>
                req.url.endsWith('openid-configuration')
                    ? { body: { authorization_endpoint: `${CIAM}/a`, token_endpoint: `${CIAM}/t` } }
                    : { body },
            );
            const auth = new Auth(new Http(f.fetch), CFG, () => 0);
            auth.restore('R0');
            return auth;
        };
        for (const body of ['', '<html>', '[]', '{}', '{"access_token":""}', '{"access_token":5}']) {
            expect((await failure(refreshed(body).accessToken())).kind).to.equal('parse');
        }
        const seen: Tokens[] = [];
        const auth = refreshed('{"access_token":"A","expires_in":0}');
        auth.onTokens = t => seen.push(t);
        await auth.accessToken();
        expect(seen).to.deep.equal([{ accessToken: 'A', refreshToken: 'R0', expiresAt: 43_200_000 }]);
    });

    const loginFailure = async (loginReply: (state: string) => FakeReply): Promise<CookidooError> => {
        const f = fakeCiam({ loginReply });
        const error = await failure(new Auth(new Http(f.fetch), CFG).accessToken());
        expect(error.message).to.not.contain('?').and.not.contain('secret');
        expect(f.requests.filter(r => r.url.includes('evil.example'))).to.have.length(0);
        return error;
    };
    const redirect = (location: string): FakeReply => ({ status: 302, headers: { location } });

    it('gives up on an endless redirect chain of the login service', async () => {
        let hops = 0;
        const error = await loginFailure(() => {
            hops++;
            return redirect(`${CIAM}/login-srv/login?again=1`);
        });
        expect(error.kind).to.equal('request');
        expect(hops).to.equal(10);
    });

    it('treats a login answer without a usable redirect as a request error', async () => {
        for (const reply of [
            { status: 200, body: 'maintenance' },
            { status: 302 },
            redirect('https://evil.example/x?a=1'),
        ]) {
            expect((await loginFailure(() => reply)).kind).to.equal('request');
        }
    });

    it('blames the credentials for an app redirect without code only if the service is not at fault', async () => {
        const app = (error: string): Promise<CookidooError> =>
            loginFailure(state => redirect(`com.vorwerk.cookidoo://code-grant?error=${error}&state=${state}`));
        expect((await app('temporarily_unavailable')).kind).to.equal('request');
        expect((await app('server_error')).kind).to.equal('request');
        expect((await app('access_denied')).kind).to.equal('auth');
    });

    it('rejects a malformed redirect target', async () => {
        expect((await loginFailure(() => redirect('http://['))).kind).to.equal('parse');
    });

    it('accepts only https discovery endpoints on the CIAM origin and caches no bad one', async () => {
        const good = { authorization_endpoint: `${CIAM}/a`, token_endpoint: `${CIAM}/t` };
        let doc = good;
        const f = fakeFetch(req =>
            req.url.endsWith('openid-configuration')
                ? { body: doc }
                : { body: { access_token: 'A', refresh_token: 'R' } },
        );
        const auth = new Auth(new Http(f.fetch), CFG, () => 0);
        auth.restore('R0');
        for (const bad of ['', '/relative', CIAM.replace('https:', 'http:'), 'https://evil.example/t']) {
            for (const key of ['authorization_endpoint', 'token_endpoint']) {
                doc = { ...good, [key]: bad };
                expect((await failure(auth.accessToken())).kind).to.equal('parse');
            }
        }
        expect(f.requests.every(r => r.url.endsWith('openid-configuration'))).to.equal(true);
        doc = good;
        expect(await auth.accessToken()).to.equal('A');
    });

    it('reads expires_in as number or numeric string and defaults a non-finite one', async () => {
        for (const [raw, seconds] of [
            ['"3600"', 3600],
            ['1e999', 43_200],
            ['-5', 43_200],
        ] as const) {
            const f = fakeFetch(req =>
                req.url.endsWith('openid-configuration')
                    ? { body: { authorization_endpoint: `${CIAM}/a`, token_endpoint: `${CIAM}/t` } }
                    : { body: `{"access_token":"A","expires_in":${raw}}` },
            );
            const auth = new Auth(new Http(f.fetch), CFG, () => 0);
            const seen: Tokens[] = [];
            auth.onTokens = t => seen.push(t);
            auth.restore('R0');
            await auth.accessToken();
            expect(seen[0].expiresAt).to.equal(seconds * 1000);
        }
    });

    it('does not renew a short-lived token on every call', async () => {
        let now = 0;
        let n = 0;
        const f = fakeFetch(req =>
            req.url.endsWith('openid-configuration')
                ? { body: { authorization_endpoint: `${CIAM}/a`, token_endpoint: `${CIAM}/t` } }
                : { body: { access_token: `A${++n}`, expires_in: 300 } },
        );
        const auth = new Auth(new Http(f.fetch), CFG, () => now);
        auth.restore('R0');
        expect(await auth.accessToken()).to.equal('A1');
        now = 149_000;
        expect(await auth.accessToken()).to.equal('A1');
        now = 150_000;
        expect(await auth.accessToken()).to.equal('A2');
    });

    it('never sends rejected credentials again', async () => {
        const f = fakeCiam({ refreshStatus: 400 });
        const auth = new Auth(new Http(f.fetch), { ...CFG, password: 'wrong' });
        auth.restore('R0');
        const first = await failure(auth.accessToken());
        const sent = f.requests.length;
        expect(await failure(auth.accessToken())).to.equal(first);
        expect(await failure(auth.renew())).to.equal(first);
        expect(f.requests).to.have.length(sent);
    });

    const MINUTE = 60_000;
    const logins = (f: ReturnType<typeof fakeFetch>): number =>
        f.requests.filter(r => r.url.includes('/login-srv/login')).length;

    it('marks a failed login as cycle-wide and sends nothing until 1, 2, 5, 15 and 15 minutes later', async () => {
        let now = 0;
        const f = fakeCiam({ loginStatus: 503 });
        const auth = new Auth(new Http(f.fetch), CFG, () => now);
        expect(auth.retryIn()).to.equal(0);
        let error = await failure(auth.accessToken());
        for (const [i, minutes] of [1, 2, 5, 15, 15].entries()) {
            expect(error.cycleWide).to.equal(true);
            expect(auth.retryIn()).to.equal(minutes * MINUTE);
            const sent = f.requests.length;
            now += minutes * MINUTE - 2000;
            for (let n = 0; n < 20; n++) {
                expect(await failure(n % 2 ? auth.accessToken() : auth.renew())).to.equal(error);
            }
            expect(f.requests).to.have.length(sent);
            expect(auth.retryIn()).to.equal(2000);
            // A poll timer that fires a little early still gets its attempt.
            now += 1995;
            error = await failure(auth.accessToken());
            expect(logins(f)).to.equal(i + 2);
        }
    });

    it('logs in again after the wait and starts over with one minute', async () => {
        let now = 0;
        const options: CiamOptions = { loginStatus: 503, refreshStatus: 400 };
        const f = fakeCiam(options);
        const auth = new Auth(new Http(f.fetch), CFG, () => now);
        await failure(auth.accessToken());
        now += MINUTE;
        await failure(auth.accessToken());
        now += 2 * MINUTE;
        options.loginStatus = undefined;
        expect(await auth.accessToken()).to.equal('A1');
        expect(auth.retryIn()).to.equal(0);
        options.loginStatus = 503;
        await failure(auth.renew());
        expect(auth.retryIn()).to.equal(MINUTE);
        // The access token was refused, so it is not handed out although it has not expired.
        const sent = f.requests.length;
        await failure(auth.accessToken());
        expect(f.requests).to.have.length(sent);
    });

    it('does not wait forever when the clock is set back', async () => {
        let now = 60 * MINUTE;
        const f = fakeCiam({ loginStatus: 503 });
        const auth = new Auth(new Http(f.fetch), CFG, () => now);
        await failure(auth.accessToken());
        now = 0;
        expect(auth.retryIn()).to.equal(0);
        await failure(auth.accessToken());
        expect(logins(f)).to.equal(2);
    });

    it('does not count a failed refresh or an abort through unload as a failed login', async () => {
        const f = fakeCiam({ refreshStatus: 503 });
        const auth = new Auth(new Http(f.fetch), CFG, () => 0);
        auth.restore('R0');
        await failure(auth.accessToken());
        expect(auth.retryIn()).to.equal(0);

        const http = new Http((_url, init) => {
            http.close(true);
            return Promise.reject(init.signal?.reason as Error);
        });
        const stopping = new Auth(http, CFG, () => 0);
        await failure(stopping.accessToken());
        expect(stopping.retryIn()).to.equal(0);
    });

    for (const [what, reply, message] of [
        [
            'a 400',
            { status: 400 },
            'Cookidoo refused the login (400). Check email and password; if they are correct, the login may have changed.',
        ],
        [
            'a 401',
            { status: 401 },
            'Cookidoo refused the login (401). Check email and password; if they are correct, the login may have changed.',
        ],
        [
            'the login form again',
            { body: '<form><input type="hidden" name="requestId" value="REQ-2"></form>' },
            'Cookidoo rejected the email address or password. Check email and password in the instance settings.',
        ],
    ] as [string, FakeReply, string][]) {
        it(`takes ${what} in answer to the credentials for a refusal and stops`, async () => {
            let now = 0;
            const f = fakeCiam({ loginReply: () => reply });
            const auth = new Auth(new Http(f.fetch), CFG, () => now);
            const error = await failure(auth.accessToken());
            expect(error.kind).to.equal('auth');
            expect(error.message).to.equal(message);
            now += 60 * MINUTE;
            expect(await failure(auth.accessToken())).to.equal(error);
            expect(logins(f)).to.equal(1);
        });
    }

    // Kinds of the errors of several logins, each after the longest wait.
    const attempts = async (count: number, reply: (attempt: number, hop: string) => FakeReply): Promise<string[]> => {
        let now = 0;
        let attempt = 0;
        const f = fakeFetch(req => {
            const url = new URL(req.url);
            if (url.pathname.endsWith('openid-configuration')) {
                return { body: { authorization_endpoint: `${CIAM}/a`, token_endpoint: `${CIAM}/t` } };
            }
            if (url.pathname === '/a') {
                attempt++;
                return { body: '<input name="requestId" value="R">' };
            }
            return reply(attempt, url.pathname);
        });
        const auth = new Auth(new Http(f.fetch), CFG, () => now);
        const kinds: string[] = [];
        for (let i = 0; i < count; i++) {
            now += 15 * MINUTE;
            kinds.push((await failure(auth.accessToken())).kind);
        }
        expect(attempt).to.equal(kinds.includes('auth') ? kinds.indexOf('auth') + 1 : count);
        return kinds;
    };

    it('does not take a 400 or 401 of a later redirect hop for a refusal at once', async () => {
        for (const status of [400, 401]) {
            const kinds = await attempts(4, (_attempt, hop) =>
                hop === '/login-srv/login' ? redirect(`${CIAM}/next`) : { status },
            );
            expect(kinds).to.deep.equal(['request', 'request', 'auth', 'auth']);
        }
    });

    it('stops after three unknown answers in a row to the credentials', async () => {
        const unknown: [string, FakeReply][] = [
            ['request', { status: 200, body: 'maintenance, requestId' }],
            ['request', { status: 302 }],
            ['request', { status: 404 }],
            ['request', redirect('https://evil.example/x?a=1')],
            ['request', redirect(`${CIAM}/login-srv/login`)],
            ['parse', redirect('http://[')],
            ['parse', redirect('com.vorwerk.cookidoo://code-grant?code=C&state=other')],
        ];
        for (const [kind, reply] of unknown) {
            expect(await attempts(4, () => reply)).to.deep.equal([kind, kind, 'auth', 'auth']);
        }
    });

    it('stops after three unknown answers to the token exchange, too', async () => {
        let now = 0;
        const f = fakeCiam({ exchangeStatus: 400 });
        const auth = new Auth(new Http(f.fetch), CFG, () => now);
        const errors: CookidooError[] = [];
        for (let i = 0; i < 4; i++) {
            errors.push(await failure(auth.accessToken()));
            now += 15 * MINUTE;
        }
        expect(errors.map(e => e.kind)).to.deep.equal(['request', 'request', 'auth', 'auth']);
        expect(errors[2].message).to.equal(
            'Cookidoo answered three logins in an unexpected way (token exchange answered 400). ' +
                'Check email and password; if they are correct, the login may have changed.',
        );
        expect(logins(f)).to.equal(3);
    });

    it('does not count outages among the unknown answers', async () => {
        const outages: ((hop: string) => FakeReply)[] = [
            () => ({ status: 403 }),
            () => ({ status: 429 }),
            () => ({ status: 500 }),
            () => ({ status: 503 }),
            () => {
                throw new Error('socket hang up');
            },
        ];
        for (const outage of outages) {
            expect(await attempts(5, (_attempt, hop) => outage(hop))).to.deep.equal(Array(5).fill('request'));
        }
        // They do not end the row either.
        expect(await attempts(5, attempt => ({ status: attempt === 2 || attempt === 4 ? 503 : 404 }))).to.deep.equal([
            ...Array<string>(4).fill('request'),
            'auth',
        ]);
    });

    it('counts unknown answers from the start after a success', async () => {
        let now = 0;
        const options: CiamOptions = { loginStatus: 404, refreshStatus: 400 };
        const auth = new Auth(new Http(fakeCiam(options).fetch), CFG, () => now);
        const attempt = async (loginStatus: number | undefined): Promise<string> => {
            now += 15 * MINUTE;
            options.loginStatus = loginStatus;
            return auth.renew().then(
                () => 'ok',
                (e: unknown) => (e as CookidooError).kind,
            );
        };
        const results: string[] = [];
        for (const status of [404, 404, undefined, 404, 404, 404]) {
            results.push(await attempt(status));
        }
        expect(results).to.deep.equal(['request', 'request', 'ok', 'request', 'request', 'auth']);
    });
});

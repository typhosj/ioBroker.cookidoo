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
    authorizeStatus?: number;
    wrongState?: boolean;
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
    });

    it('renew() forces a refresh', async () => {
        const f = fakeCiam();
        const auth = new Auth(new Http(f.fetch), CFG, () => 0);
        await auth.accessToken();
        await auth.renew();
        expect(await auth.accessToken()).to.equal('A2');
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

    it('gives up on an endless redirect chain of the login service', async () => {
        const inner = fakeCiam();
        let hops = 0;
        const f = fakeFetch(async req => {
            if (req.url.includes('/login-srv/') || req.url.endsWith('/loop')) {
                hops++;
                return { status: 302, headers: { location: `${CIAM}/loop` } };
            }
            const r = await inner.fetch(req.url, { method: req.method, headers: req.headers });
            return {
                status: r.status,
                headers: Object.fromEntries(r.headers),
                body: await new Response(r.body).text(),
            };
        });
        expect((await failure(new Auth(new Http(f.fetch), CFG).accessToken())).kind).to.equal('auth');
        expect(hops).to.equal(10);
    });
});

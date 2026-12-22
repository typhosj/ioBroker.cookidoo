import { createHash, randomBytes } from 'node:crypto';
import type { Http, HttpRequest } from './http';
import type { Locale } from './locales';
import { CookidooError, cycleWide, isAuth, isRecord, num } from './util';

export const CIAM = 'https://ciam.prod.cookidoo.vorwerk-digital.com';
/** Public OAuth2 client of the Cookidoo Android app (cookidoo-api docs/oauth-client.md). */
export const CLIENT_ID = 'mobile-android';
export const REDIRECT_URI = 'com.vorwerk.cookidoo://code-grant';
const SCOPE = 'openid profile email offline offline_access';
/** The login is served behind Cloudflare, which blocks non-browser user agents. */
export const BROWSER_UA =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36';
const EXPIRY_MARGIN_MS = 300_000;
const DEFAULT_EXPIRES_S = 43_200;
const MAX_LOGIN_HOPS = 10;
/** Errors of the app redirect that say the service failed, not the credentials. */
const TEMPORARY_OAUTH_ERRORS = ['server_error', 'temporarily_unavailable'];

/** Token set of one login or refresh. */
export interface Tokens {
    /** Bearer token for the API. */
    accessToken: string;
    /** Token for the next refresh. */
    refreshToken: string;
    /** ms since epoch */
    expiresAt: number;
}

/** What the API client needs from the login. */
export interface TokenSource {
    /** A valid access token, renewed when needed. */
    accessToken(): Promise<string>;
    /** Forces a new access token. */
    renew(): Promise<void>;
}

/** PKCE verifier and its S256 challenge. */
export function pkcePair(): { verifier: string; challenge: string } {
    const verifier = randomBytes(48).toString('base64url');
    return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

/**
 * The hidden requestId of the CIAM login form; exactly one distinct value is accepted.
 *
 * @param html the login page
 */
export function extractRequestId(html: string): string {
    const ids = new Set<string>();
    for (const match of html.matchAll(/<input\b[^>]*>/gi)) {
        const tag = match[0];
        if (/\bname=["']requestId["']/i.test(tag)) {
            const value = /\bvalue=["']([^"']+)["']/i.exec(tag);
            if (value) {
                ids.add(value[1]);
            }
        }
    }
    if (ids.size !== 1) {
        throw new CookidooError(
            'parse',
            ids.size ? 'login page has several requestIds' : 'login page has no requestId',
        );
    }
    return [...ids][0];
}

function parseJson(text: string): unknown {
    try {
        return JSON.parse(text) as unknown;
    } catch {
        return undefined;
    }
}

function isCiamUrl(value: unknown): value is string {
    if (typeof value !== 'string' || !URL.canParse(value)) {
        return false;
    }
    const url = new URL(value);
    return url.protocol === 'https:' && url.origin === CIAM;
}

function parseTokens(text: string, previousRefresh: string | undefined, now: number): Tokens {
    const body = parseJson(text);
    if (!isRecord(body) || typeof body.access_token !== 'string' || !body.access_token) {
        throw new CookidooError('parse', 'unexpected token answer');
    }
    const refreshToken =
        typeof body.refresh_token === 'string' && body.refresh_token ? body.refresh_token : previousRefresh;
    if (!refreshToken) {
        throw new CookidooError('parse', 'token answer without refresh token');
    }
    const seconds = num(body.expires_in);
    const expiresIn = seconds !== null && seconds > 0 ? seconds : DEFAULT_EXPIRES_S;
    return { accessToken: body.access_token, refreshToken, expiresAt: now + expiresIn * 1000 };
}

function rejected(): CookidooError {
    return new CookidooError('auth', 'Cookidoo rejected the email address or password');
}

/** Account and market of the login. */
export interface AuthConfig {
    /** Email address of the account. */
    email: string;
    /** Password of the account. */
    password: string;
    /** Market of the account. */
    locale: Locale;
}

/** OAuth2 authorization code + PKCE against Vorwerk's CIAM, as the Cookidoo app does it. */
export class Auth implements TokenSource {
    /** Called with every new token set, so it can be stored. */
    public onTokens: ((tokens: Tokens) => void) | undefined;
    private tokens: Tokens | undefined;
    private margin = EXPIRY_MARGIN_MS;
    private oidc: { authorize: string; token: string } | undefined;
    private pending: Promise<void> | undefined;
    /** Set for good once the credentials were refused: trying again could lock the account. */
    private rejection: CookidooError | undefined;

    /**
     * @param http HTTP layer whose cookie jar the login uses
     * @param cfg account and market
     * @param now clock in ms, default Date.now
     */
    public constructor(
        private readonly http: Http,
        private readonly cfg: AuthConfig,
        private readonly now: () => number = Date.now,
    ) {}

    /**
     * Restores a refresh token saved by an earlier run; the first request refreshes it.
     *
     * @param refreshToken the saved token
     */
    public restore(refreshToken: string): void {
        this.tokens = { accessToken: '', refreshToken, expiresAt: 0 };
    }

    /** The current access token, renewed five minutes (short-lived: half its life) before it expires. */
    public async accessToken(): Promise<string> {
        if (this.rejection || !this.tokens || this.now() >= this.tokens.expiresAt - this.margin) {
            await this.renew();
        }
        if (!this.tokens) {
            throw new CookidooError('auth', 'not logged in');
        }
        return this.tokens.accessToken;
    }

    /** Refresh, or log in when there is no refresh token or it is refused. One renewal at a time. */
    public renew(): Promise<void> {
        this.pending ??= this.doRenew().finally(() => {
            this.pending = undefined;
        });
        return this.pending;
    }

    private async doRenew(): Promise<void> {
        if (this.rejection) {
            throw this.rejection;
        }
        try {
            await this.refreshOrLogin();
        } catch (error) {
            if (isAuth(error)) {
                this.rejection = error;
            }
            throw cycleWide(error);
        }
    }

    private async refreshOrLogin(): Promise<void> {
        const refreshToken = this.tokens?.refreshToken;
        if (refreshToken) {
            try {
                await this.refresh(refreshToken);
                return;
            } catch (error) {
                if (!isAuth(error)) {
                    throw error;
                }
            }
        }
        await this.login();
    }

    private headers(): Record<string, string> {
        return { 'user-agent': BROWSER_UA, accept: 'application/json' };
    }

    private async discovery(): Promise<{ authorize: string; token: string }> {
        if (!this.oidc) {
            const r = await this.http.request(`${CIAM}/.well-known/openid-configuration`, { headers: this.headers() });
            if (r.status !== 200) {
                throw new CookidooError('request', `OIDC discovery answered ${r.status}`, r.status);
            }
            const doc = parseJson(r.text);
            if (!isRecord(doc) || !isCiamUrl(doc.authorization_endpoint) || !isCiamUrl(doc.token_endpoint)) {
                throw new CookidooError('parse', 'unexpected OIDC discovery document');
            }
            this.oidc = { authorize: doc.authorization_endpoint, token: doc.token_endpoint };
        }
        return this.oidc;
    }

    private async login(): Promise<void> {
        const oidc = await this.discovery();
        this.http.jar.clear();
        const { verifier, challenge } = pkcePair();
        const state = randomBytes(12).toString('base64url');
        const params = new URLSearchParams({
            response_type: 'code',
            client_id: CLIENT_ID,
            redirect_uri: REDIRECT_URI,
            market: this.cfg.locale.country,
            scope: SCOPE,
            state,
            code_challenge: challenge,
            code_challenge_method: 'S256',
            ui_locales: this.cfg.locale.language,
        });
        const page = await this.http.request(`${oidc.authorize}?${params.toString()}`, {
            follow: true,
            headers: { 'user-agent': BROWSER_UA },
        });
        if (page.status !== 200) {
            throw new CookidooError('request', `login page answered ${page.status}`, page.status);
        }
        const code = await this.submit(extractRequestId(page.text), state, new URL(page.url));
        const r = await this.http.request(oidc.token, {
            method: 'POST',
            headers: this.headers(),
            body: new URLSearchParams({
                grant_type: 'authorization_code',
                code,
                redirect_uri: REDIRECT_URI,
                code_verifier: verifier,
                client_id: CLIENT_ID,
            }),
        });
        if (r.status !== 200) {
            throw new CookidooError('request', `token exchange answered ${r.status}`, r.status);
        }
        this.set(parseTokens(r.text, undefined, this.now()));
    }

    /**
     * Posts the credentials and follows the CIAM redirects until the app redirect carries the code.
     *
     * @param requestId id of the login form
     * @param state OAuth state the redirect must repeat
     * @param form URL of the login page; a redirect back to it means the login was refused
     */
    private async submit(requestId: string, state: string, form: URL): Promise<string> {
        let url = `${CIAM}/login-srv/login`;
        let req: HttpRequest = {
            method: 'POST',
            headers: { 'user-agent': BROWSER_UA },
            body: new URLSearchParams({ requestId, username: this.cfg.email, password: this.cfg.password }),
        };
        for (let hop = 0; hop < MAX_LOGIN_HOPS; hop++) {
            const r = await this.http.request(url, req);
            if (r.status >= 400) {
                throw new CookidooError('request', `login service answered ${r.status}`, r.status);
            }
            const location = r.headers.get('location');
            if (r.status < 300 || r.status > 399 || !location) {
                throw new CookidooError('request', `login service answered ${r.status} without a redirect`, r.status);
            }
            if (location.startsWith(REDIRECT_URI)) {
                const query = new URLSearchParams(location.slice(location.indexOf('?') + 1));
                if (query.get('state') !== state) {
                    throw new CookidooError('parse', 'OAuth state mismatch');
                }
                const code = query.get('code');
                if (code) {
                    return code;
                }
                if (TEMPORARY_OAUTH_ERRORS.includes(query.get('error') ?? '')) {
                    throw new CookidooError('request', 'login service is temporarily unavailable');
                }
                throw rejected();
            }
            if (!URL.canParse(location, url)) {
                throw new CookidooError('parse', 'login service sent a malformed redirect');
            }
            const next = new URL(location, url);
            if (next.origin === form.origin && next.pathname === form.pathname) {
                throw rejected();
            }
            if (next.origin !== CIAM) {
                throw new CookidooError('request', 'login service redirected to an unexpected origin');
            }
            url = next.toString();
            req = { headers: { 'user-agent': BROWSER_UA } };
        }
        throw new CookidooError('request', 'login service redirected too often');
    }

    private async refresh(refreshToken: string): Promise<void> {
        const oidc = await this.discovery();
        const r = await this.http.request(oidc.token, {
            method: 'POST',
            // Needed to unregister with an expired token; also, a refresh token may work only once.
            signOff: true,
            headers: this.headers(),
            body: new URLSearchParams({
                grant_type: 'refresh_token',
                refresh_token: refreshToken,
                client_id: CLIENT_ID,
            }),
        });
        if (r.status === 400 || r.status === 401) {
            throw new CookidooError('auth', `token refresh answered ${r.status}`, r.status);
        }
        if (r.status !== 200) {
            throw new CookidooError('request', `token refresh answered ${r.status}`, r.status);
        }
        this.set(parseTokens(r.text, refreshToken, this.now()));
    }

    private set(tokens: Tokens): void {
        this.tokens = tokens;
        this.margin = Math.min(EXPIRY_MARGIN_MS, (tokens.expiresAt - this.now()) / 2);
        try {
            this.onTokens?.(tokens);
        } catch {
            // Storing failed: the next start logs in again.
        }
    }
}

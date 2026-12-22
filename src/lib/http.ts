import { CookidooError, isRecord } from './util';

/** The fetch signature Http needs. */
export type FetchFn = (url: string, init: RequestInit) => Promise<Response>;

/** Options of one request. */
export interface HttpRequest {
    /** HTTP method, default GET. */
    method?: string;
    /** Extra request headers. */
    headers?: Record<string, string>;
    /** Request body. */
    body?: string | URLSearchParams;
    /** Sent as JSON with content-type application/json; wins over `body`. */
    json?: unknown;
    /** Follow redirects by hand so the cookies of every hop are kept. Default: return the redirect. */
    follow?: boolean;
    /** Part of the sign-off from Cookidoo: still allowed after `close(true)`. */
    signOff?: boolean;
}

/** A fully read answer. */
interface HttpResponse {
    /** HTTP status. */
    status: number;
    /** URL of the answer that was returned (after followed redirects). */
    url: string;
    /** Response headers. */
    headers: Headers;
    /** Body text, at most MAX_BYTES. */
    text: string;
}

/** Timeout of one request; every followed redirect is a request of its own. */
export const TIMEOUT_MS = 15_000;
/** Largest accepted body. */
export const MAX_BYTES = 2 * 1024 * 1024;
const MAX_REDIRECTS = 10;

/**
 * Cookies by host name. Known limit: keeps name=value only; Domain, Path and Expires are
 * ignored. Enough for the login redirect chain, which stays on one host per cookie.
 */
export class CookieJar {
    private readonly byHost = new Map<string, Map<string, string>>();

    /**
     * Keeps the name=value pairs of Set-Cookie lines; an empty value deletes the cookie.
     *
     * @param url the answering URL
     * @param setCookies Set-Cookie header lines
     */
    public store(url: string, setCookies: string[]): void {
        if (!setCookies.length) {
            return;
        }
        const host = new URL(url).hostname;
        let jar = this.byHost.get(host);
        if (!jar) {
            jar = new Map();
            this.byHost.set(host, jar);
        }
        for (const line of setCookies) {
            const pair = line.split(';', 1)[0];
            const eq = pair.indexOf('=');
            if (eq <= 0) {
                continue;
            }
            const name = pair.slice(0, eq).trim();
            const value = pair.slice(eq + 1).trim();
            if (value) {
                jar.set(name, value);
            } else {
                jar.delete(name);
            }
        }
    }

    /**
     * The Cookie header value for the URL host, if any.
     *
     * @param url the URL about to be requested
     */
    public header(url: string): string | undefined {
        const jar = this.byHost.get(new URL(url).hostname);
        return jar?.size ? [...jar].map(([name, value]) => `${name}=${value}`).join('; ') : undefined;
    }

    /**
     * Forgets all cookies.
     */
    public clear(): void {
        this.byHost.clear();
    }
}

/**
 * Reads a body up to `max` bytes.
 *
 * @param response a fetch response
 * @param max largest body accepted
 */
export async function readCapped(response: Response, max = MAX_BYTES): Promise<string> {
    if (!response.body) {
        return '';
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) {
            break;
        }
        size += value.byteLength;
        if (size > max) {
            await reader.cancel();
            throw new CookidooError('parse', `answer larger than ${max} bytes`);
        }
        chunks.push(value);
    }
    return Buffer.concat(chunks).toString('utf8');
}

function where(method: string, url: string): string {
    const u = new URL(url);
    return `${method} ${u.host}${u.pathname}`;
}

/**
 * A code or name of a failed fetch, e.g. ENOTFOUND or TimeoutError. Never its message: that can
 * hold a URL with credentials or an authorization header value.
 *
 * @param error anything thrown by fetch or a body read
 */
function reason(error: unknown): string {
    const cause = error instanceof Error ? error.cause : undefined;
    for (const e of [cause, error]) {
        if (isRecord(e) && typeof e.code === 'string' && /^[A-Z][A-Z0-9_]{1,50}$/.test(e.code)) {
            return e.code;
        }
    }
    return error instanceof Error && /^[A-Za-z]{1,40}$/.test(error.name) ? error.name : 'unknown error';
}

/** A running request. */
interface Run {
    /** Ends the request, on a timeout or on `close`. */
    controller: AbortController;
    signOff: boolean;
    /** Lets go of the current timeout. Its reference to the timeout keeps that from being collected. */
    disarm: () => void;
}

/** fetch with timeout, size cap, cookie jar and hand-followed redirects. */
export class Http {
    public readonly jar = new CookieJar();
    private readonly running = new Set<Run>();
    private closed: 'no' | 'all but the sign-off' | 'yes' = 'no';

    // Looked up at call time, so the integration test's preload can replace global fetch.
    /**
     * @param fetchFn the fetch to use, default global fetch
     */
    public constructor(private readonly fetchFn: FetchFn = (url, init) => globalThis.fetch(url, init)) {}

    /**
     * Aborts the running requests and refuses new ones, for good.
     *
     * @param allowSignOff true: spare requests marked `signOff` until the next call
     */
    public close(allowSignOff = false): void {
        if (this.closed !== 'yes') {
            this.closed = allowSignOff ? 'all but the sign-off' : 'yes';
        }
        for (const { controller, signOff } of this.running) {
            if (!this.allows(signOff)) {
                controller.abort();
            }
        }
    }

    /** True once `close` was called: requests may fail because of the unload. */
    public get closing(): boolean {
        return this.closed !== 'no';
    }

    private allows(signOff: boolean): boolean {
        return this.closed === 'no' || (signOff && this.closed !== 'yes');
    }

    /**
     * Sends a request, following redirects when `follow` is set.
     *
     * @param url absolute URL
     * @param req method, headers, body and redirect handling
     */
    public async request(url: string, req: HttpRequest = {}): Promise<HttpResponse> {
        const run: Run = {
            controller: new AbortController(),
            signOff: req.signOff === true,
            disarm: () => undefined,
        };
        if (!this.allows(run.signOff)) {
            run.controller.abort();
        }
        this.running.add(run);
        try {
            return await this.send(url, req, run);
        } finally {
            run.disarm();
            this.running.delete(run);
        }
    }

    /**
     * Gives the next request of a run the full time. No `AbortSignal.any`: before Node 22.15 the garbage
     * collector removes a timeout that only `any` refers to, and it never fires.
     *
     * @param run the running request
     */
    private arm(run: Run): void {
        run.disarm();
        const timeout = AbortSignal.timeout(TIMEOUT_MS);
        const expire = (): void => run.controller.abort(timeout.reason);
        timeout.addEventListener('abort', expire);
        run.disarm = () => timeout.removeEventListener('abort', expire);
    }

    private async send(url: string, req: HttpRequest, run: Run): Promise<HttpResponse> {
        let current = url;
        let method = (req.method ?? 'GET').toUpperCase();
        let body: string | URLSearchParams | undefined = req.json !== undefined ? JSON.stringify(req.json) : req.body;
        const headers: Record<string, string> = { ...req.headers };
        if (req.json !== undefined) {
            headers['content-type'] = 'application/json';
        }
        for (let hop = 0; ; hop++) {
            const response = await this.once(current, method, headers, body, run);
            const location = response.headers.get('location');
            const redirect = response.status >= 300 && response.status <= 399 && location;
            if (!req.follow || !redirect) {
                return {
                    status: response.status,
                    url: current,
                    headers: response.headers,
                    text: await this.read(response, method, current),
                };
            }
            await response.body?.cancel();
            if (hop >= MAX_REDIRECTS) {
                throw new CookidooError('request', `${where(method, url)}: too many redirects`);
            }
            if (!URL.canParse(location, current)) {
                throw new CookidooError('parse', `${where(method, current)}: malformed redirect target`);
            }
            const next = new URL(location, current);
            if (next.origin !== new URL(current).origin) {
                for (const name of Object.keys(headers)) {
                    if (name.toLowerCase() === 'authorization') {
                        delete headers[name];
                    }
                }
            }
            current = next.toString();
            if (response.status !== 307 && response.status !== 308) {
                method = 'GET';
                body = undefined;
                delete headers['content-type'];
            }
        }
    }

    private async read(response: Response, method: string, url: string): Promise<string> {
        try {
            return await readCapped(response);
        } catch (error) {
            if (error instanceof CookidooError) {
                throw error;
            }
            throw new CookidooError('request', `${where(method, url)} failed: ${reason(error)}`);
        }
    }

    private async once(
        url: string,
        method: string,
        headers: Record<string, string>,
        body: string | URLSearchParams | undefined,
        run: Run,
    ): Promise<Response> {
        const cookie = this.jar.header(url);
        let response: Response;
        try {
            run.controller.signal.throwIfAborted();
            this.arm(run);
            response = await this.fetchFn(url, {
                method,
                headers: cookie ? { ...headers, cookie } : headers,
                body,
                redirect: 'manual',
                signal: run.controller.signal,
            });
        } catch (error) {
            throw new CookidooError('request', `${where(method, url)} failed: ${reason(error)}`);
        }
        this.jar.store(url, response.headers.getSetCookie());
        return response;
    }
}

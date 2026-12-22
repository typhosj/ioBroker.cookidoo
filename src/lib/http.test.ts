import { expect } from 'chai';
import { mock } from 'node:test';
import { fakeFetch, response } from '../../test/fakes';
import { CookieJar, Http, TIMEOUT_MS, readCapped } from './http';
import { CookidooError } from './util';

describe('http', () => {
    it('keeps cookies per host and sends them back', () => {
        const jar = new CookieJar();
        jar.store('https://a.example/x', ['sid=1; Path=/; HttpOnly', 'other=2']);
        jar.store('https://b.example/', ['b=3']);
        expect(jar.header('https://a.example/y')).to.equal('sid=1; other=2');
        jar.store('https://a.example/', ['sid=; Max-Age=0']);
        expect(jar.header('https://a.example/')).to.equal('other=2');
        expect(jar.header('https://c.example/')).to.equal(undefined);
        jar.clear();
        expect(jar.header('https://b.example/')).to.equal(undefined);
    });

    it('follows redirects by hand, keeps the cookies of every hop, turns POST into GET on 302', async () => {
        const f = fakeFetch(req => {
            if (req.url === 'https://a.example/start') {
                return { status: 302, headers: { location: '/next', 'set-cookie': 's=1' } };
            }
            if (req.url === 'https://a.example/next') {
                return { body: `cookie=${req.headers.cookie ?? ''} method=${req.method} body=${req.body}` };
            }
            return undefined;
        });
        const r = await new Http(f.fetch).request('https://a.example/start', {
            method: 'POST',
            body: 'x=1',
            follow: true,
        });
        expect(r.status).to.equal(200);
        expect(r.url).to.equal('https://a.example/next');
        expect(r.text).to.equal('cookie=s=1 method=GET body=');
    });

    it('keeps method and body on 307', async () => {
        const f = fakeFetch(req =>
            req.url.endsWith('/a')
                ? { status: 307, headers: { location: '/b' } }
                : { body: `${req.method} ${req.body}` },
        );
        const r = await new Http(f.fetch).request('https://a.example/a', {
            method: 'POST',
            json: { k: 1 },
            follow: true,
        });
        expect(r.text).to.equal('POST {"k":1}');
        expect(f.requests[1].headers['content-type']).to.equal('application/json');
    });

    it('returns the redirect itself without follow', async () => {
        const f = fakeFetch(() => ({ status: 302, headers: { location: 'app://x?code=1' } }));
        const r = await new Http(f.fetch).request('https://a.example/');
        expect(r.status).to.equal(302);
        expect(r.headers.get('location')).to.equal('app://x?code=1');
    });

    it('stops after ten redirects', async () => {
        const f = fakeFetch(() => ({ status: 302, headers: { location: '/loop' } }));
        const error = await new Http(f.fetch)
            .request('https://a.example/loop', { follow: true })
            .catch((e: unknown) => e);
        expect(error).to.be.instanceOf(CookidooError).with.property('kind', 'request');
        expect(f.requests).to.have.length(11);
    });

    it('turns a network error into a request error without the query string', async () => {
        const http = new Http(() => Promise.reject(new Error('socket hang up')));
        const error = await http.request('https://a.example/path?code=SECRET').catch((e: unknown) => e);
        expect(error).to.be.instanceOf(CookidooError).with.property('kind', 'request');
        expect((error as Error).message)
            .to.contain('a.example/path')
            .and.not.contain('SECRET');
    });

    it('caps the response size', async () => {
        const big = response({ body: 'x'.repeat(2000) });
        const error = await readCapped(big, 1000).catch((e: unknown) => e);
        expect(error).to.be.instanceOf(CookidooError).with.property('kind', 'parse');
        expect(await readCapped(response({ body: 'small' }), 1000)).to.equal('small');
    });

    describe('timeout and close()', () => {
        let timeouts: { ms: number; expire: () => void }[];
        let signal: AbortSignal;

        beforeEach(() => {
            timeouts = [];
            mock.method(AbortSignal, 'timeout', (ms: number) => {
                const c = new AbortController();
                timeouts.push({ ms, expire: () => c.abort(new DOMException('SECRET', 'TimeoutError')) });
                return c.signal;
            });
        });
        afterEach(() => mock.reset());

        const aborted = (reject: (reason: Error) => void): void =>
            signal.addEventListener('abort', () => reject(signal.reason as Error));
        const fetchThatHangs =
            (during: string) =>
            (_url: string, init: RequestInit): Promise<Response> => {
                signal = init.signal as AbortSignal;
                if (during === 'headers') {
                    return new Promise((_resolve, reject) => aborted(reject));
                }
                const body = new ReadableStream({
                    start(controller) {
                        controller.enqueue(new Uint8Array([1]));
                        aborted(reason => controller.error(reason));
                    },
                });
                return Promise.resolve({ status: 200, headers: new Headers(), body } as Response);
            };

        for (const during of ['headers', 'body']) {
            for (const [by, shown] of [
                ['the timeout', 'TimeoutError'],
                ['close()', 'AbortError'],
            ]) {
                it(`${by} ends a request that waits for the ${during}`, async () => {
                    const http = new Http(fetchThatHangs(during));
                    const failed = http.request('https://a.example/path?code=SECRET').catch((e: unknown) => e);
                    await new Promise(resolve => setImmediate(resolve));
                    expect(timeouts.map(t => t.ms)).to.deep.equal([TIMEOUT_MS]);
                    if (by === 'close()') {
                        http.close();
                    } else {
                        timeouts[0].expire();
                    }
                    const error = await failed;
                    expect(error).to.be.instanceOf(CookidooError).with.property('kind', 'request');
                    expect((error as Error).message).to.equal(`GET a.example/path failed: ${shown}`);
                });
            }
        }

        it('gives every redirect hop its own timeout and lets go of it afterwards', async () => {
            const signals: AbortSignal[] = [];
            const f = fakeFetch(req =>
                req.url.endsWith('/a') ? { status: 302, headers: { location: '/b' } } : { body: 'done' },
            );
            const http = new Http((url, init) => {
                // The timeout of the hop before no longer counts.
                timeouts.at(-2)?.expire();
                signals.push(init.signal as AbortSignal);
                return f.fetch(url, init);
            });
            expect((await http.request('https://a.example/a', { follow: true })).text).to.equal('done');
            expect(timeouts).to.have.length(2);
            timeouts[1].expire();
            expect(signals.map(s => s.aborted)).to.deep.equal([false, false]);
        });
    });

    it('passes an abort signal to fetch', async () => {
        let signal: AbortSignal | null | undefined;
        await new Http((_url, init) => {
            signal = init.signal;
            return Promise.resolve(response({}));
        }).request('https://a.example/');
        expect(signal).to.be.instanceOf(AbortSignal);
    });

    it('turns a body read failure into a request error without the query string', async () => {
        const broken = new ReadableStream({
            pull(controller) {
                controller.error(new Error('socket reset'));
            },
        });
        const http = new Http(() => Promise.resolve({ status: 200, headers: new Headers(), body: broken } as Response));
        const error = await http.request('https://a.example/path?code=SECRET').catch((e: unknown) => e);
        expect(error).to.be.instanceOf(CookidooError).with.property('kind', 'request');
        expect((error as Error).message)
            .to.contain('a.example/path')
            .and.not.contain('SECRET');
    });

    it('drops Authorization on a redirect to another origin only', async () => {
        const f = fakeFetch(req => {
            if (req.url === 'https://a.example/start') {
                return { status: 302, headers: { location: 'https://b.example/x' } };
            }
            if (req.url === 'https://b.example/x') {
                return { status: 302, headers: { location: '/y' } };
            }
            return {};
        });
        await new Http(f.fetch).request('https://a.example/start', {
            headers: { Authorization: 'Bearer T' },
            follow: true,
        });
        expect(f.requests[0].headers.authorization).to.equal('Bearer T');
        expect(f.requests[1].headers.authorization).to.equal(undefined);
        expect(f.requests[2].headers.authorization).to.equal(undefined);
    });

    it('turns a malformed redirect target into a parse error without the query string', async () => {
        const f = fakeFetch(() => ({ status: 302, headers: { location: 'https://[bad?code=SECRET' } }));
        const error = await new Http(f.fetch)
            .request('https://a.example/path?code=SECRET', { follow: true })
            .catch((e: unknown) => e);
        expect(error).to.be.instanceOf(CookidooError).with.property('kind', 'parse');
        expect((error as Error).message)
            .to.contain('a.example/path')
            .and.not.contain('SECRET');
        expect(f.requests).to.have.length(1);
    });

    const failures: [string, Error, string][] = [
        ['a header value', new TypeError('Headers.append: "Bearer SECRET" is an invalid header value.'), 'TypeError'],
        [
            'a cause code',
            new TypeError('fetch failed SECRET', {
                cause: Object.assign(new Error('getaddrinfo SECRET'), { code: 'ENOTFOUND' }),
            }),
            'ENOTFOUND',
        ],
        ['a timeout', new DOMException('SECRET', 'TimeoutError'), 'TimeoutError'],
        ['an odd code', Object.assign(new Error('SECRET'), { code: 'https://u:SECRET@x' }), 'Error'],
    ];

    for (const [name, failure, shown] of failures) {
        it(`reports a fetch or body failure with ${name} by a safe reason only`, async () => {
            const body = new ReadableStream({
                pull(controller) {
                    controller.error(failure);
                },
            });
            for (const fetch of [
                () => Promise.reject(failure),
                () => Promise.resolve({ status: 200, headers: new Headers(), body } as Response),
            ]) {
                const error = await new Http(fetch).request('https://a.example/path').catch((e: unknown) => e);
                expect(error).to.be.instanceOf(CookidooError).with.property('kind', 'request');
                expect((error as Error).message).to.equal(`GET a.example/path failed: ${shown}`);
            }
        });
    }

    /** A fetch that never answers but follows its signal; `sent` holds the paths. */
    function pendingFetch(): { http: Http; sent: string[] } {
        const sent: string[] = [];
        const http = new Http((url, init) => {
            sent.push(new URL(url).pathname);
            return new Promise((_resolve, reject) =>
                init.signal?.addEventListener('abort', () => reject(init.signal?.reason as Error)),
            );
        });
        return { http, sent };
    }

    it('close() aborts running requests and refuses new ones', async () => {
        const { http, sent } = pendingFetch();
        const running = http.request('https://a.example/one', { signOff: true }).catch((e: unknown) => e);
        http.close();
        const later = http.request('https://a.example/two', { signOff: true }).catch((e: unknown) => e);
        for (const [path, promise] of [
            ['one', running],
            ['two', later],
        ] as const) {
            const error = await promise;
            expect(error).to.be.instanceOf(CookidooError).with.property('kind', 'request');
            expect((error as Error).message).to.equal(`GET a.example/${path} failed: AbortError`);
        }
        expect(sent).to.deep.equal(['/one']);
        http.close(true);
        await http.request('https://a.example/three', { signOff: true }).catch(() => undefined);
        expect(sent).to.deep.equal(['/one']);
    });

    it('close(true) spares the sign-off until close()', async () => {
        const { http, sent } = pendingFetch();
        const done: string[] = [];
        const send = (path: string, signOff: boolean): Promise<unknown> =>
            http.request(`https://a.example/${path}`, { signOff }).catch(() => done.push(path));
        const all = [send('a', false), send('b', true)];
        http.close(true);
        all.push(send('c', false), send('d', true));
        await new Promise(resolve => setImmediate(resolve));
        expect(sent).to.deep.equal(['/a', '/b', '/d']);
        expect(done).to.have.members(['a', 'c']);
        http.close();
        await Promise.all(all);
        expect(done).to.have.length(4);
    });

    it('close() stops a redirect chain', async () => {
        let close = (): void => undefined;
        const f = fakeFetch(() => {
            close();
            return { status: 302, headers: { location: '/next' } };
        });
        const chain = new Http(f.fetch);
        close = () => chain.close();
        expect(await chain.request('https://a.example/', { follow: true }).catch((e: unknown) => e)).to.be.instanceOf(
            CookidooError,
        );
        expect(f.requests).to.have.length(1);
    });
});

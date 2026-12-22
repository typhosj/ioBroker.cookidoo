import { expect } from 'chai';
import {
    BACKOFF_STEPS_MS,
    CookidooError,
    Latest,
    Serial,
    allFailed,
    cycleWide,
    errorText,
    isAuth,
    isForbidden,
    isOutage,
    isRecord,
    nextBackoff,
    num,
    str,
} from './util';

describe('util', () => {
    it('isRecord accepts plain objects only', () => {
        expect(isRecord({})).to.equal(true);
        expect(isRecord([])).to.equal(false);
        expect(isRecord(null)).to.equal(false);
        expect(isRecord('x')).to.equal(false);
    });

    it('str trims, cuts and rejects non-strings and blanks', () => {
        expect(str('  a  ')).to.equal('a');
        expect(str('   ')).to.equal(null);
        expect(str(5)).to.equal(null);
        expect(str(undefined)).to.equal(null);
        expect(str('abcdef', 3)).to.equal('abc');
        expect(str('x'.repeat(600))).to.have.length(500);
    });

    it('num takes finite numbers and plain numeric strings', () => {
        expect(num(3)).to.equal(3);
        expect(num('1500.0')).to.equal(1500);
        expect(num(' -2 ')).to.equal(-2);
        expect(num(NaN)).to.equal(null);
        expect(num(Infinity)).to.equal(null);
        expect(num('1e3')).to.equal(null);
        expect(num('abc')).to.equal(null);
        expect(num('')).to.equal(null);
        expect(num(null)).to.equal(null);
    });

    it('nextBackoff walks 1, 2, 5, 15 minutes and stays at 15', () => {
        expect(BACKOFF_STEPS_MS).to.deep.equal([60_000, 120_000, 300_000, 900_000]);
        expect(nextBackoff(undefined)).to.equal(60_000);
        expect(nextBackoff(60_000)).to.equal(120_000);
        expect(nextBackoff(120_000)).to.equal(300_000);
        expect(nextBackoff(300_000)).to.equal(900_000);
        expect(nextBackoff(900_000)).to.equal(900_000);
        expect(nextBackoff(12_345)).to.equal(60_000);
    });

    it('CookidooError carries kind and status', () => {
        const e = new CookidooError('request', 'GET /x answered 503', 503);
        expect(e).to.be.instanceOf(Error);
        expect(e.kind).to.equal('request');
        expect(e.status).to.equal(503);
        expect(errorText(e)).to.equal('GET /x answered 503');
        expect(errorText('plain')).to.equal('plain');
    });

    it('tells outages from area failures', () => {
        expect(isOutage(new CookidooError('request', 'GET /x timed out'))).to.equal(true);
        for (const status of [500, 503, 401, 403, 429]) {
            expect(isOutage(new CookidooError('request', 'x', status)), String(status)).to.equal(true);
        }
        expect(isOutage(new CookidooError('request', 'x', 404))).to.equal(false);
        expect(isOutage(new CookidooError('parse', 'x'))).to.equal(false);
        expect(isOutage(new CookidooError('auth', 'x'))).to.equal(false);
        expect(isOutage(new TypeError('fetch failed'))).to.equal(true);
    });

    it('counts a failed login or discovery as an outage whatever its kind', () => {
        for (const error of [new CookidooError('parse', 'x'), new CookidooError('request', 'x', 404)]) {
            expect(isOutage(cycleWide(error))).to.equal(true);
        }
        expect(isOutage(cycleWide(new CookidooError('auth', 'x')))).to.equal(false);
        const other = new TypeError('x');
        expect(cycleWide(other)).to.equal(other);
    });

    it('isForbidden accepts the 403 of one resource only', () => {
        expect(isForbidden(new CookidooError('request', 'x', 403))).to.equal(true);
        expect(isForbidden(new CookidooError('request', 'x', 401))).to.equal(false);
        expect(isForbidden(cycleWide(new CookidooError('request', 'x', 403)))).to.equal(false);
        expect(isForbidden(new TypeError('x'))).to.equal(false);
    });

    it('isAuth accepts rejected credentials only', () => {
        expect(isAuth(new CookidooError('auth', 'x'))).to.equal(true);
        expect(isAuth(new CookidooError('request', 'x', 401))).to.equal(false);
        expect(isAuth({ kind: 'auth' })).to.equal(false);
        expect(isAuth(undefined)).to.equal(false);
    });

    it('allFailed needs at least one attempt and no success', () => {
        expect(allFailed([])).to.equal(false);
        expect(allFailed([false])).to.equal(true);
        expect(allFailed([false, false])).to.equal(true);
        expect(allFailed([false, true])).to.equal(false);
    });

    it('Latest marks an older run as outdated once a newer one of the same key starts', () => {
        const runs = new Latest();
        const poll = runs.start('shoppingList');
        const other = runs.start('recipes');
        expect(poll()).to.equal(true);
        const refresh = runs.start('shoppingList');
        expect(poll()).to.equal(false);
        expect(refresh()).to.equal(true);
        expect(other()).to.equal(true);
    });

    it('Serial runs work in order and goes on after a failure', async () => {
        const serial = new Serial();
        const seen: string[] = [];
        let release = (): void => undefined;
        const first = serial.run(async () => {
            await new Promise<void>(resolve => (release = resolve));
            seen.push('first');
            throw new Error('broken');
        });
        const second = serial.run(() => {
            seen.push('second');
            return Promise.resolve(2);
        });
        await Promise.resolve();
        expect(seen).to.deep.equal([]);
        release();
        expect(await first.catch(errorText)).to.equal('broken');
        expect(await second).to.equal(2);
        expect(seen).to.deep.equal(['first', 'second']);
    });
});

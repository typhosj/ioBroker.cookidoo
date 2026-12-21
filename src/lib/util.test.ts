import { expect } from 'chai';
import { BACKOFF_STEPS_MS, CookidooError, errorText, isRecord, nextBackoff, num, str } from './util';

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
});

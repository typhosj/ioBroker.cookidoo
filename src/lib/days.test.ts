import { expect } from 'chai';
import { addDays, localDay, parseDay } from './days';

const TODAY = '2026-12-21';

describe('days', () => {
    it('handles days', () => {
        expect(localDay(new Date(2026, 11, 21, 23, 59).getTime())).to.equal('2026-12-21');
        expect(addDays('2026-12-28', 7)).to.equal('2027-01-04');
        expect(parseDay('2026-11-21', TODAY)).to.equal('2026-11-21'); // −30
        expect(parseDay('2026-11-20', TODAY)).to.equal(undefined); // −31
        expect(parseDay('2027-12-21', TODAY)).to.equal('2027-12-21'); // +365
        expect(parseDay('2027-12-22', TODAY)).to.equal(undefined); // +366
        expect(parseDay('2026-02-30', TODAY)).to.equal(undefined);
        expect(parseDay('24.12.2026', TODAY)).to.equal(undefined);
        expect(parseDay(20261224, TODAY)).to.equal(undefined);
    });
});

import { expect } from 'chai';
import { LANGUAGES, TEXTS, languageOf, text } from './texts';

describe('texts', () => {
    it('has every text in every language with the same placeholders', () => {
        for (const [key, byLang] of Object.entries(TEXTS)) {
            const placeholders = (byLang.en.match(/\{\d\}/g) ?? []).sort().join();
            for (const lang of LANGUAGES) {
                expect(byLang[lang], `${key}.${lang}`).to.be.a('string').and.not.equal('');
                expect((byLang[lang].match(/\{\d\}/g) ?? []).sort().join(), `${key}.${lang}`).to.equal(placeholders);
                expect(byLang[lang], `${key}.${lang}`).to.not.match(/Ã|Â/);
            }
        }
    });

    it('falls back to English and fills placeholders', () => {
        for (const value of ['xx', '', 'DE', 'toString', null, undefined, 5, ['de']]) {
            expect(languageOf(value), String(value)).to.equal('en');
        }
        expect(LANGUAGES).to.have.length(11);
        expect(LANGUAGES.map(languageOf)).to.deep.equal([...LANGUAGES]);
        expect(text('de', 'diagWritten', 'cookidoo.0'))
            .to.contain('cookidoo.0')
            .and.not.contain('{0}');
        expect(text('en', 'diagFailed', '$& {0}')).to.equal('Diagnostics file not written: $& {0}');
        expect(text('en', 'diagFailed')).to.equal('Diagnostics file not written: {0}');
    });
});

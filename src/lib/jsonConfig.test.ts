import { expect } from 'chai';
import fs from 'node:fs';
import path from 'node:path';
import { localeKey, normalizeConfig, POLL_MAX, POLL_MIN, WEEKS_MAX } from './config';
import { LOCALES } from './locales';
import { LANGUAGES } from './texts';

type Item = Record<string, unknown>;

const root = path.join(__dirname, '../..');
const read = (file: string): unknown => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));
const page = read('admin/jsonConfig.json') as { i18n: unknown; type: string; items: Record<string, Item> };
const ioPackage = read('io-package.json') as { native: Record<string, unknown> };
const items = page.items;

const INPUTS = ['text', 'password', 'autocomplete', 'checkbox', 'number'];
const VALID = { ...ioPackage.native, email: 'a@b.de', password: 'secret' };

/**
 * Compiles a jsonConfig expression the way admin does.
 *
 * @param code expression of the schema
 */
function compile(code: unknown): (data: Record<string, unknown>) => unknown {
    const source = String(code);
    return new Function('data', source.includes('return') ? source : `return ${source}`) as (
        data: Record<string, unknown>,
    ) => unknown;
}

describe('jsonConfig', () => {
    it('has one input of the right type for every native value', () => {
        const inputs = Object.keys(items).filter(key => INPUTS.includes(String(items[key].type)));
        expect(inputs.sort()).to.deep.equal(Object.keys(ioPackage.native).sort());
        for (const [key, value] of Object.entries(ioPackage.native)) {
            if (typeof value !== 'string') {
                expect(items[key].type, key).to.equal(typeof value === 'boolean' ? 'checkbox' : 'number');
            }
        }
        expect(items.password.type).to.equal('password');
    });

    it('offers exactly the bundled locales, among them the default', () => {
        const values = (items.locale.options as { value: string }[]).map(o => o.value);
        expect(values).to.deep.equal(LOCALES.map(localeKey));
        expect(values).to.include(ioPackage.native.locale);
        expect(items.locale.freeSolo).to.equal(false);
        const valid = compile(items.locale.validator);
        expect(values.filter(locale => valid({ locale }) !== true)).to.deep.equal([]);
    });

    it('marks the locale labels as codes that need no translation', () => {
        const options = items.locale.options as Item[];
        expect(options.filter(option => option.noTranslation !== true)).to.deep.equal([]);
    });

    it('bounds the numbers like the runtime', () => {
        expect(items.pollMinutes).to.include({ min: POLL_MIN, max: POLL_MAX });
        expect(items.weeksAhead).to.include({ min: 0, max: WEEKS_MAX });
        expect(items.pollMinutes.help).to.contain(`from ${POLL_MIN} to ${POLL_MAX}`);
        expect(items.weeksAhead.help).to.contain(`from 0 to ${WEEKS_MAX}`);
    });

    const cases: Record<string, { good: unknown[]; bad: unknown[] }> = {
        email: {
            good: ['a@b.de', ' a@b.de '],
            bad: ['ab.de', '@', 'a@', '@b', 'a b@c', 'a@b@c', '', ' ', null, undefined, 5],
        },
        password: { good: ['x', ' x '], bad: ['', null, undefined, 5] },
        locale: { good: ['de/de-DE'], bad: ['xx/yy', 'de', 'de/de-DE ', '', null, undefined, 5] },
        pollMinutes: { good: [POLL_MIN, 10, POLL_MAX], bad: [POLL_MIN - 1, POLL_MAX + 1, 1.5, '', '10', null, NaN] },
        weeksAhead: { good: [0, WEEKS_MAX], bad: [-1, WEEKS_MAX + 1, 0.5, '', '1', null, NaN] },
    };
    for (const [key, { good, bad }] of Object.entries(cases)) {
        it(`saves ${key} only when the runtime takes it unchanged`, () => {
            expect(items[key].validatorNoSaveOnError).to.equal(true);
            expect(items[key].help, 'shown as the error hint').to.be.a('string').and.not.equal('');
            expect(items[key], 'always correctable').to.not.have.any.keys('hidden', 'disabled');
            const valid = compile(items[key].validator);
            for (const [values, expected] of [
                [good, true],
                [bad, false],
            ] as const) {
                for (const value of values) {
                    const native = { ...VALID, [key]: value };
                    const { problems, warnings } = normalizeConfig(native);
                    expect(problems.length + warnings.length === 0, `runtime: ${String(value)}`).to.equal(expected);
                    expect(valid(native), `page: ${String(value)}`).to.equal(expected);
                }
            }
        });
    }

    it('leaves the answer of the diagnostics button to the adapter, with progress and a timeout', () => {
        expect(items.diagnostics).to.include({ type: 'sendTo', command: 'diagnostics', showProcess: true });
        expect(items.diagnostics.timeout).to.be.a('number').and.greaterThan(0);
        expect(items.diagnostics).to.not.have.any.keys('result', 'error');
        expect(Object.values(items).filter(item => item.type === 'sendTo')).to.have.length(1);
    });

    it('has a size for every breakpoint that never grows', () => {
        for (const [key, item] of Object.entries(items)) {
            const sizes = ['xs', 'sm', 'md', 'lg', 'xl'].map(size => item[size]) as number[];
            expect(sizes[0], key).to.equal(12);
            sizes.forEach((size, i) => {
                expect(size, key)
                    .to.be.a('number')
                    .and.within(1, sizes[i - 1] ?? 12);
            });
        }
    });

    it('has every text in every language, without mojibake', () => {
        expect(page.i18n).to.equal(true);
        const keys = new Set<string>();
        for (const item of Object.values(items)) {
            for (const field of ['label', 'text', 'help', 'title', 'tooltip', 'unit', 'placeholder']) {
                if (typeof item[field] === 'string') {
                    keys.add(item[field]);
                }
            }
        }
        const files = fs.readdirSync(path.join(root, 'admin/i18n')).sort();
        expect(files).to.deep.equal(LANGUAGES.map(lang => `${lang}.json`).sort());
        for (const lang of LANGUAGES) {
            const texts = read(`admin/i18n/${lang}.json`) as Record<string, unknown>;
            expect(Object.keys(texts).sort(), lang).to.deep.equal([...keys].sort());
            for (const [key, value] of Object.entries(texts)) {
                expect(value, `${lang}: ${key}`)
                    .to.be.a('string')
                    .and.match(/\S/)
                    .and.not.match(/[ÃÂ][\u0080-\u00bf]|\ufffd|—/);
                if (lang === 'en') {
                    expect(value).to.equal(key);
                } else if (key.includes(' ')) {
                    expect(value, `${lang}: untranslated`).to.not.equal(key);
                }
            }
        }
    });
});

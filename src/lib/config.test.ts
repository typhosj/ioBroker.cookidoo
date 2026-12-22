import { expect } from 'chai';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { LOCALES } from './locales';
import { findLocale, localeKey, normalizeConfig } from './config';

const VALID = {
    email: 'cook@example.org',
    password: 'secret',
    locale: 'de/de-DE',
    live: true,
    shoppingList: true,
    calendar: false,
    recipes: true,
    collections: true,
    pollMinutes: 10,
    weeksAhead: 1,
};

describe('config', () => {
    it('bundles 373 unique markets with https origins', () => {
        expect(LOCALES).to.have.length(373);
        expect(new Set(LOCALES.map(localeKey)).size).to.equal(373);
        for (const l of LOCALES) {
            expect(l.origin).to.match(/^https:\/\/[a-z0-9.-]+$/);
        }
    });

    it('keeps the generated market files in step with their source', () => {
        const tool = path.join(__dirname, '../../tools/locales.js');
        const { status, stderr } = spawnSync(process.execPath, [tool, '--check'], { encoding: 'utf8' });
        expect(stderr).to.equal('');
        expect(status).to.equal(0);
    });

    it('finds a locale by key only', () => {
        expect(findLocale('de/de-DE')).to.deep.equal({
            country: 'de',
            language: 'de-DE',
            origin: 'https://cookidoo.de',
        });
        expect(findLocale('us/en-US')?.origin).to.equal('https://cookidoo.thermomix.com');
        expect(findLocale('xx/de-DE')).to.equal(undefined);
        expect(findLocale(5)).to.equal(undefined);
    });

    it('accepts a valid configuration without warnings', () => {
        const r = normalizeConfig(VALID);
        expect(r.problems).to.deep.equal([]);
        expect(r.warnings).to.deep.equal([]);
        expect(r.settings?.calendar).to.equal(false);
        expect(r.settings?.locale.language).to.equal('de-DE');
    });

    it('reports missing credentials and an unknown locale as problems', () => {
        const r = normalizeConfig({ ...VALID, email: ' ', password: '', locale: 'zz/zz' });
        expect(r.settings).to.equal(undefined);
        expect(r.problems).to.have.length(3);
        expect(normalizeConfig(undefined).problems).to.have.length(3);
        expect(normalizeConfig({ ...VALID, email: 'no-at-sign' }).problems).to.have.length(1);
    });

    it('takes an email address only with text on both sides of one @, trimmed', () => {
        for (const email of ['@', 'a@', '@b', 'a b@c', 'a@b@c', ' @ ']) {
            const r = normalizeConfig({ ...VALID, email });
            expect(r.settings, email).to.equal(undefined);
            expect(r.problems, email).to.have.length(1);
        }
        expect(normalizeConfig({ ...VALID, email: '  cook@example.org ' }).settings?.email).to.equal(
            'cook@example.org',
        );
    });

    it('clamps or defaults the poll interval', () => {
        const at = (v: unknown): number | undefined =>
            normalizeConfig({ ...VALID, pollMinutes: v }).settings?.pollMinutes;
        expect(at(1)).to.equal(1);
        expect(at(60)).to.equal(60);
        expect(at(0)).to.equal(1);
        expect(at(-1)).to.equal(1);
        expect(at(61)).to.equal(60);
        expect(at(NaN)).to.equal(10);
        expect(at('10')).to.equal(10);
        expect(at(2.5)).to.equal(10);
        expect(normalizeConfig({ ...VALID, pollMinutes: 61 }).warnings).to.have.length(1);
    });

    it('clamps or defaults the weeks ahead', () => {
        const at = (v: unknown): number | undefined =>
            normalizeConfig({ ...VALID, weeksAhead: v }).settings?.weeksAhead;
        expect(at(0)).to.equal(0);
        expect(at(4)).to.equal(4);
        expect(at(5)).to.equal(4);
        expect(at(-1)).to.equal(0);
        expect(at(undefined)).to.equal(1);
    });

    it('defaults non-boolean area switches to on with a warning', () => {
        const r = normalizeConfig({ ...VALID, live: 'false' });
        expect(r.settings?.live).to.equal(true);
        expect(r.warnings).to.have.length(1);
    });
});

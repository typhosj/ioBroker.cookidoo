import { describe, expect, it } from 'vitest';

import CookidooCooking from './CookidooCooking';
import CookidooRecipes from './CookidooRecipes';
import CookidooShoppingList from './CookidooShoppingList';
import CookidooWeekPlan from './CookidooWeekPlan';
import { lookOf } from './Kitchen';
import translations from './translations';
import { instanceOf, isOn } from './widgetInfo';

const LANGUAGES = ['de', 'en', 'es', 'fr', 'it', 'nl', 'pl', 'pt', 'ru', 'uk', 'zh-cn'];
const PREFIX = 'vis_2_widgets_cookidoo_';
const dictionaries = translations as Record<string, Record<string, string>>;
const english = dictionaries.en;
const placeholders = (text: string): number => text.split('%s').length - 1;
const WIDGETS = [CookidooShoppingList, CookidooWeekPlan, CookidooRecipes, CookidooCooking];

describe('widget info', () => {
    it.each(WIDGETS)('%o has an icon and texts for everything the editor shows', widget => {
        const info = widget.getWidgetInfo();
        expect(info.visPrev).toMatch(/^<svg [^>]*viewBox="0 0 24 24"[^>]*><path d="[Mm][^"]+"/);
        const fields = info.visAttrs.flatMap(group => group.fields ?? []) as {
            label?: string;
            tooltip?: string;
            options?: { label: string }[];
        }[];
        const options = fields.flatMap(field => field.options ?? []).map(option => option.label);
        const groups = info.visAttrs.map(group => group.label).filter(Boolean);
        const keys = [info.visSetLabel, info.visWidgetLabel, info.visHelp, ...groups, ...options];
        for (const key of [...keys, ...fields.flatMap(field => [field.label, field.tooltip].filter(Boolean))]) {
            expect(english[key as string], String(key)).toBeTruthy();
        }
        expect(fields[0]).toMatchObject({ name: 'instance', type: 'instance', adapter: 'cookidoo' });
    });

    it('gives each widget its own ID and icon', () => {
        expect(new Set(WIDGETS.map(widget => widget.getWidgetInfo().id)).size).toBe(4);
        expect(new Set(WIDGETS.map(widget => widget.getWidgetInfo().visPrev)).size).toBe(4);
    });

    it('reads attributes, also unusable ones', () => {
        expect([true, 'true', false, 'false', undefined, 5].map(value => isOn(value, true))).toEqual([
            true,
            true,
            false,
            false,
            true,
            true,
        ]);
        expect(instanceOf('cookidoo.2')).toBe('cookidoo.2');
        for (const bad of [undefined, 1, '', 'cookidoo', 'admin.0', 'cookidoo.0.x']) {
            expect(instanceOf(bad)).toBe('cookidoo.0');
        }
    });

    it('takes the colours of the theme and falls back for each', () => {
        const palette = { mode: 'dark', background: { paper: '#123' }, primary: { main: 5 } };
        expect(lookOf({ palette })).toMatchObject({ dark: true, paper: '#123', accent: '#4c8c5c', text: '#ffffff' });
        expect(lookOf(undefined)).toMatchObject({ dark: false, paper: '#ffffff' });
    });

    it('prefers the colours of the widget and derives the others from them', () => {
        const colors = { background: '#3b4963', text: '#eef6fb', accent: '#55b8d8' };
        expect(lookOf({ palette: { mode: 'light' } }, colors)).toEqual({
            dark: true,
            paper: 'rgb(59, 73, 99)',
            surface: 'rgba(0, 0, 0, 0.2)',
            text: 'rgb(238, 246, 251)',
            muted: 'rgba(238, 246, 251, 0.75)',
            accent: 'rgb(85, 184, 216)',
            onAccent: '#212121',
            border: 'rgba(238, 246, 251, 0.3)',
            error: '#ffb4ab',
            button: 'rgba(255, 255, 255, 0.16)',
            field: 'rgba(255, 255, 255, 0.09)',
            fieldLabel: 'rgba(238, 246, 251, 0.75)',
            fieldActive: 'rgb(85, 184, 216)',
        });
        const fields = {
            onAccent: '#003643',
            button: '#4b6b7e',
            field: '#344e61',
            fieldLabel: '#b9d4e2',
            fieldActive: '#9bdcf3',
        };
        expect(lookOf(undefined, { ...colors, ...fields })).toMatchObject({
            onAccent: 'rgb(0, 54, 67)',
            button: 'rgb(75, 107, 126)',
            field: 'rgb(52, 78, 97)',
            fieldLabel: 'rgb(185, 212, 226)',
            fieldActive: 'rgb(155, 220, 243)',
        });
        // Text that can be read on the background, without a text colour.
        expect(lookOf(undefined, { background: '#000' }).text).toBe('rgb(255, 255, 255)');
        expect(lookOf({ palette: { mode: 'dark' } }, { background: 'rgb(255, 255, 255)' })).toMatchObject({
            dark: false,
            text: 'rgb(33, 33, 33)',
        });
        expect(lookOf(undefined, { accent: '#003643' }).onAccent).toBe('#ffffff');
    });

    it('takes a colour without its transparency and ignores what is none', () => {
        // The dialog uses the background too and would be see-through.
        for (const value of ['#11223300', '#1230', 'rgba(17, 34, 51, 0.5)', ' #112233 ', '#123']) {
            expect(lookOf(undefined, { background: value }).paper, value).toBe('rgb(17, 34, 51)');
        }
        for (const bad of [
            undefined,
            null,
            '',
            5,
            {},
            'red',
            'transparent',
            '#12',
            '#12345',
            '#gggggg',
            'rgb(1, 2)',
            'rgb(300, 0, 0)',
        ]) {
            const colors = {
                background: bad,
                text: bad,
                accent: bad,
                onAccent: bad,
                button: bad,
                field: bad,
                fieldLabel: bad,
                fieldActive: bad,
            };
            expect(lookOf(undefined, colors), JSON.stringify(bad)).toEqual(lookOf(undefined));
        }
    });

    it('offers the colours in every widget', () => {
        for (const widget of WIDGETS) {
            const fields = widget.getWidgetInfo().visAttrs.flatMap(group => group.fields ?? []) as {
                name: string;
                type?: string;
            }[];
            expect(fields.filter(field => field.type === 'color').map(field => field.name)).toEqual([
                'colorBackground',
                'colorText',
                'colorAccent',
                ...(widget === CookidooCooking
                    ? []
                    : ['colorOnAccent', 'colorButton', 'colorField', 'colorFieldLabel', 'colorFieldActive']),
            ]);
        }
    });
});

describe('translations', () => {
    it('has every key in every language, with the same placeholders', () => {
        // vis-2 reads { en, de, ... } per language only when en, de and ru exist.
        expect(Object.keys(translations).sort()).toEqual(LANGUAGES);
        for (const language of LANGUAGES) {
            const dictionary = dictionaries[language];
            expect(Object.keys(dictionary).sort(), language).toEqual(Object.keys(english).sort());
            for (const [key, text] of Object.entries(dictionary)) {
                expect(key.startsWith(PREFIX)).toBe(true);
                expect(text.trim(), `${language} ${key}`).not.toBe('');
                expect(placeholders(text), `${language} ${key}`).toBe(placeholders(english[key]));
            }
        }
    });

    it('leaves no text in English by accident', () => {
        for (const language of LANGUAGES.filter(entry => entry !== 'en')) {
            const same = Object.keys(english).filter(key => dictionaries[language][key] === english[key]);
            expect(same, language).toEqual([`${PREFIX}set`]);
        }
    });
});

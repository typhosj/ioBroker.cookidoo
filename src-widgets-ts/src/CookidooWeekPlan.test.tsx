import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { columnsFor, WeekPlan } from './CookidooWeekPlan';
import { fakeSocket } from './test/fakeSocket';
import { button, mount, settle } from './test/mount';

const WEEK = JSON.stringify([
    { date: '2026-12-22', recipes: [{ id: 'r1', title: 'Soup', totalTime: 1800, image: null }] },
    { date: '2026-12-29', recipes: [{ id: 'r2', title: null }] },
]);
const days = (container: HTMLElement): string[] =>
    [...container.querySelectorAll('section')].map(day => day.firstElementChild?.textContent ?? '');

beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 22, 23, 59, 50));
});
afterEach(() => vi.useRealTimers());

describe('WeekPlan', () => {
    it('shows the weeks that the instance reads, from Monday on, with empty days', async () => {
        const container = await mount(
            fakeSocket({ 'calendar.week': WEEK }, { weeksAhead: 1 }),
            <WeekPlan hidePast={false} />,
        );
        expect(days(container)).toHaveLength(14);
        expect(days(container)[0]).toBe('Mon, Dec 21');
        expect(container.querySelector('[aria-current]')?.textContent).toContain('Soup');
        expect(container.textContent).toContain('r2');
    });

    it('falls back to the current week without a usable setting', async () => {
        for (const native of [undefined, {}, { weeksAhead: 'x' }, { weeksAhead: 99 }, { weeksAhead: -1 }]) {
            const container = await mount(fakeSocket({ 'calendar.week': WEEK }, native), <WeekPlan hidePast={false} />);
            expect(days(container)).toHaveLength(7);
        }
        const socket = fakeSocket({ 'calendar.week': WEEK });
        socket.getObject = () => Promise.reject(new Error('permissionError'));
        expect(days(await mount(socket, <WeekPlan hidePast={false} />))).toHaveLength(7);
    });

    it('moves on at midnight', async () => {
        const container = await mount(fakeSocket({ 'calendar.week': WEEK }), <WeekPlan hidePast />);
        expect(days(container)[0]).toBe('Tue, Dec 22');
        await settle(() => vi.advanceTimersByTime(30_000));
        expect(days(container)[0]).toBe('Wed, Dec 23');
    });

    it.each([
        [true, 0],
        [false, 1],
    ])('with hideLink %s shows %i links in the recipe', async (hideLink, count) => {
        const socket = fakeSocket({ 'calendar.week': WEEK });
        socket.answer = () => ({
            ok: true,
            recipe: { id: 'r1', title: 'Soup', url: 'https://cookidoo.de/r1', ingredients: [] },
        });
        const container = await mount(
            socket,
            <WeekPlan
                hidePast={false}
                hideLink={hideLink}
            />,
        );
        await settle(() => container.querySelector<HTMLElement>('section button')?.click());
        expect(document.querySelectorAll('[role="dialog"] a')).toHaveLength(count);
    });

    it('removes a recipe from the day it was opened from and closes the dialog', async () => {
        const socket = fakeSocket({ 'calendar.week': WEEK });
        const container = await mount(socket, <WeekPlan hidePast={false} />);
        await settle(() => container.querySelector<HTMLElement>('section button')?.click());
        await settle(() => button('removeFromPlan').click());
        expect(socket.sent.at(-1)).toMatchObject({
            command: 'calendar.removeRecipe',
            data: { recipe: 'r1', date: '2026-12-22' },
        });
        expect(document.querySelector('[role="dialog"]')).toBeNull();
    });

    it('names the language of a title, which the browser needs to hyphenate it', async () => {
        const socket = fakeSocket({ 'calendar.week': WEEK });
        const container = await mount(socket, <WeekPlan hidePast={false} />, { language: 'de' });
        expect(container.querySelector('section button [lang]')?.getAttribute('lang')).toBe('de');
        expect(container.querySelector('section button [lang]')?.textContent).toBe('Soup');
    });

    it('names the setting when the area is off', async () => {
        const container = await mount(fakeSocket(), <WeekPlan hidePast={false} />);
        expect(container.textContent).toBe('vis_2_widgets_cookidoo_area_calendar');
    });

    it('shows a recipe as a row in one column, and as a tile otherwise', async () => {
        for (const [width, direction] of [
            [370, 'row'],
            [600, 'column'],
        ] as const) {
            vi.stubGlobal(
                'ResizeObserver',
                class {
                    constructor(private readonly report: (entries: unknown[]) => void) {}
                    observe(): void {
                        this.report([{ contentRect: { width } }]);
                    }
                    disconnect(): void {}
                },
            );
            const container = await mount(fakeSocket({ 'calendar.week': WEEK }), <WeekPlan hidePast={false} />);
            expect(container.querySelector<HTMLElement>('section button')?.style.flexDirection).toBe(direction);
        }
        vi.unstubAllGlobals();
    });

    it('stands in one column when narrow', () => {
        expect([0, 300, 479, 480, 899, 900].map(columnsFor)).toEqual([3, 1, 1, 3, 3, 7]);
    });
});

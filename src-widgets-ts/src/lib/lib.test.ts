import { afterEach, describe, expect, it, vi } from 'vitest';

import { fakeSocket } from '../test/fakeSocket';
import { COMMAND_TIMEOUT_MS, errorKey, runCommand } from './command';
import { parseCollections, parseDetails, parseHits, parseRecipes, parseShoppingList, parseWeek } from './data';
import { addDays, amount, countdown, dayLabel, duration, localDay, monday } from './format';
import { subscribeStates } from './link';

const BAD = [undefined, null, 5, true, '', 'x', '{', '{}', 'null', '5'];

describe('data', () => {
    it('returns null for a state that holds no list and drops unusable entries', () => {
        for (const parse of [parseShoppingList, parseRecipes, parseWeek, parseCollections]) {
            for (const bad of BAD) {
                expect(parse(bad), String(bad)).toBeNull();
            }
            expect(parse('[]')).toEqual([]);
            expect(parse('[null, 5, "x", [], {}, {"id": 5}]')).toEqual([]);
        }
    });

    it('reads the shopping list', () => {
        const item = { id: 'a', name: 'Milk', quantity: 1, unit: 'l', checked: true, kind: 'additional' };
        expect(parseShoppingList(JSON.stringify([item, { id: 'b', name: 'Salt', quantity: 'x' }]))).toEqual([
            { id: 'a', name: 'Milk', quantity: 1, unit: 'l', checked: true, additional: true },
            { id: 'b', name: 'Salt', quantity: null, unit: null, checked: false, additional: false },
        ]);
    });

    it('takes only https pictures and falls back to the ID as title', () => {
        const image = (value: unknown): unknown => parseHits([{ id: 'r1', image: value }])[0].image;
        expect(image('https://assets.tmecosys.com/a.jpg')).toBe('https://assets.tmecosys.com/a.jpg');
        for (const bad of ['http://x/a', 'javascript:alert(1)', 'data:image/png;base64,x', 'https://x/"a', '', 5]) {
            expect(image(bad), String(bad)).toBeNull();
        }
        expect(parseHits([{ id: 'r1' }])[0].title).toBe('r1');
        expect(parseHits('x')).toEqual([]);
    });

    it('reads week and collections with odd nested lists', () => {
        expect(parseWeek('[{"date":"2026-12-22","recipes":"x"},{"date":"22.12."}]')).toEqual([
            { date: '2026-12-22', recipes: [] },
        ]);
        const chapters = [null, { recipes: [{ id: 'r1', title: 'A' }, {}] }, { title: 'B' }];
        const parsed = parseCollections(JSON.stringify([{ id: 'c', chapters }, { id: 'd' }]));
        expect(parsed?.[0].chapters.map(chapter => [chapter.title, chapter.recipes.length])).toEqual([
            ['', 1],
            ['B', 0],
        ]);
        expect(parsed?.[1]).toEqual({ id: 'd', title: 'd', chapters: [] });
    });

    it('reads details and refuses unusable ones', () => {
        const salt = { name: 'Salt', quantity: 1, quantityTo: 2, unit: 'g', preparation: 'fine', optional: true };
        const details = parseDetails({
            id: 'r1',
            title: 'A',
            url: 'https://cookidoo.de/r1',
            servings: 4,
            ingredients: [{ items: [{ ...salt, alternative: { name: 'Soy' } }, {}] }, { title: 'empty', items: [] }],
        });
        expect(details?.ingredients).toHaveLength(1);
        expect(details?.ingredients?.[0].items).toHaveLength(1);
        expect(details?.ingredients?.[0].items[0]).toMatchObject({ ...salt, alternative: { name: 'Soy' } });
        expect(parseDetails({ id: 'r1', url: 'javascript:alert(1)', ingredients: 'x' })).toMatchObject({
            url: null,
            ingredients: null,
        });
        for (const bad of [null, undefined, [], 'x', {}]) {
            expect(parseDetails(bad)).toBeNull();
        }
    });

    it('reads difficulty, categories and nutrition, also from an adapter that sends none', () => {
        const nutrition = { quantity: 1, unit: 'portion', values: [{ type: 'kcal', value: 0, unit: 'kcal' }] };
        expect(parseDetails({ id: 'r1', difficulty: 'medium', categories: ['Soups', 5, ''], nutrition })).toMatchObject(
            { difficulty: 'medium', categories: ['Soups'], nutrition },
        );
        const none = { difficulty: null, categories: [], nutrition: null };
        for (const odd of [
            {},
            { difficulty: 'constructor', categories: 'x', nutrition: 'x' },
            { nutrition: { values: [null, {}, { type: 'fat', value: 'x' }] } },
        ]) {
            expect(parseDetails({ id: 'r1', ...odd }), JSON.stringify(odd)).toMatchObject(none);
        }
    });
});

describe('format', () => {
    it('counts days across months, years and the change to summer time', () => {
        expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
        expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
        expect(addDays('2026-03-28', 2)).toBe('2026-03-30');
        expect(monday('2026-12-21')).toBe('2026-12-21');
        expect(monday('2026-12-27')).toBe('2026-12-21');
        expect(localDay(new Date(2026, 0, 5, 23, 59).getTime())).toBe('2026-01-05');
        expect(dayLabel('2026-12-22', 'en')).toBe('Tue, Dec 22');
    });

    it('formats durations and the countdown at their limits', () => {
        expect([null, 0, -5, 20, 2700, 3600, 5400].map(duration)).toEqual([
            '',
            '',
            '',
            '1 min',
            '45 min',
            '1:00 h',
            '1:30 h',
        ]);
        expect([-1, 0, 1, 59_001, 245_000, 3_600_000].map(countdown)).toEqual([
            '0:00',
            '0:00',
            '0:01',
            '1:00',
            '4:05',
            '1:00:00',
        ]);
    });

    it('formats amounts in the language', () => {
        expect(amount({ quantity: 25, quantityTo: 30, unit: 'g' }, 'en')).toBe('25–30 g');
        expect(amount({ quantity: 0.5, unit: null }, 'de')).toBe('0,5');
        expect(amount({ quantity: null, unit: null }, 'en')).toBe('');
    });
});

describe('runCommand', () => {
    afterEach(() => vi.useRealTimers());

    it('returns the answer, the error text or "no answer"', async () => {
        const socket = fakeSocket();
        const run = (): ReturnType<typeof runCommand> => runCommand(socket, 'cookidoo.0', 'x', { a: 1 });
        expect(await run()).toEqual({ ok: true, data: { ok: true } });
        expect(socket.sent).toEqual([{ instance: 'cookidoo.0', command: 'x', data: { a: 1 } }]);
        socket.answer = () => ({ ok: false, error: 'not found' });
        expect(await run()).toEqual({ ok: false, error: 'not found' });
        for (const odd of [undefined, null, 'x', {}, { ok: 'true' }, { ok: false, error: 5 }]) {
            socket.answer = () => odd;
            expect(await run()).toEqual({ ok: false, error: 'no answer' });
        }
        socket.answer = () => 'permissionError';
        expect(await run()).toEqual({ ok: false, error: 'permissionError' });
        expect(errorKey('permissionError')).toBe('error_permission');
        socket.sendTo = () => Promise.reject(new Error('permissionError'));
        expect(await run()).toEqual({ ok: false, error: 'Error: permissionError' });
    });

    it('stops waiting after the timeout and sends only once', async () => {
        vi.useFakeTimers();
        const socket = fakeSocket();
        const sendTo = vi.fn(() => new Promise<unknown>(() => undefined));
        socket.sendTo = sendTo;
        const answer = runCommand(socket, 'cookidoo.0', 'x', {});
        await vi.advanceTimersByTimeAsync(COMMAND_TIMEOUT_MS);
        expect(await answer).toEqual({ ok: false, error: 'timeout' });
        expect(sendTo).toHaveBeenCalledTimes(1);
    });

    it('knows the errors with a translation', () => {
        expect(errorKey('not found')).toBe('error_notFound');
        expect(errorKey('constructor')).toBeUndefined();
        expect(errorKey('something else')).toBeUndefined();
    });
});

describe('subscribeStates', () => {
    it('reads the states again after a reconnect and stops after the unsubscribe', async () => {
        const socket = fakeSocket({ a: 1 });
        const seen: unknown[] = [];
        const stop = subscribeStates(socket, ['cookidoo.0.a'], (_id, state) => void seen.push(state?.val));
        await Promise.resolve();
        socket.disconnect();
        socket.emit('cookidoo.0.a', 2);
        socket.reconnect();
        await new Promise(resolve => setTimeout(resolve));
        expect(seen).toEqual([1, 2]);
        stop();
        socket.emit('cookidoo.0.a', 3);
        socket.reconnect();
        await new Promise(resolve => setTimeout(resolve));
        expect(seen).toEqual([1, 2]);
    });
});

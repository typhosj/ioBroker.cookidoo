import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type FakeSocket, fakeSocket } from '../test/fakeSocket';
import type { Ingredient } from './data';
import { CONFIRM_MS, FORMATS, stapleTest, targetOf, transfer, transferItems } from './transfer';

const ID = '0_userdata.0.list';
const line = (name: string, quantity: number | null = null, unit: string | null = null): Ingredient => ({
    name,
    quantity,
    unit,
    quantityTo: null,
    preparation: 'chopped',
    optional: false,
});
const withTarget = (): FakeSocket => {
    const socket = fakeSocket();
    socket.emit(ID, '');
    return socket;
};

describe('targetOf', () => {
    it('takes a state of any instance and nothing else', () => {
        for (const id of [ID, 'bring.0.9b3ba561-02ad.saveItemTranslated', 'alias.0.Küche.Liste', ` ${ID} `]) {
            expect(targetOf(id, 'json')).toEqual({ id: id.trim(), format: 'json' });
        }
        for (const bad of [
            undefined,
            null,
            5,
            '',
            'nothing_selected',
            'bring.0',
            'system.adapter.x.0',
            'a.0.*',
            'a.0.b c',
        ]) {
            expect(targetOf(bad, 'x'), String(bad)).toEqual({ id: '', format: 'nameAmount' });
        }
        expect(targetOf('system.0.x', undefined).id).toBe('');
    });
});

describe('transferItems', () => {
    const lines = [
        line('Butter', 50, 'g'),
        line('Salz'),
        line('butter', 20, 'g'),
        line('Tomaten, getrocknet', 1.5, 'kg'),
    ];

    it('writes each format and adds up the amounts of one ingredient', () => {
        const all = Object.fromEntries(FORMATS.map(format => [format, transferItems(lines, 'de', format)]));
        expect(all).toEqual({
            nameAmount: ['Butter, 50 g + 20 g', 'Salz', 'Tomaten, getrocknet, 1,5 kg'],
            amountName: ['50 g + 20 g Butter', 'Salz', '1,5 kg Tomaten, getrocknet'],
            name: ['Butter', 'Salz', 'Tomaten, getrocknet'],
            json: [
                '{"name":"Butter","description":"50 g + 20 g"}',
                '{"name":"Salz"}',
                '{"name":"Tomaten, getrocknet","description":"1,5 kg"}',
            ],
        });
    });

    it('keeps the line of an own recipe, quotes and nothing at all intact', () => {
        const own = [line('1,5 l Milch'), line(' , ')];
        expect(transferItems(own, 'de', 'nameAmount')).toEqual(['1.5 l Milch']);
        expect(transferItems([own[0]], 'de', 'amountName')).toEqual(['1,5 l Milch']);
        expect(JSON.parse(transferItems([line('"00" \\ Mehl', 1)], 'de', 'json')[0])).toEqual({
            name: '"00" \\ Mehl',
            description: '1',
        });
        expect(transferItems([], 'de', 'json')).toEqual([]);
    });
});

describe('stapleTest', () => {
    it('finds whole words in any case', () => {
        const test = stapleTest(' salz, Zucker ,, Öl;schwarzer Pfeffer');
        for (const name of ['Salz', '1 TL SALZ', 'brauner Zucker', 'öl', 'Salz, grob', 'schwarzer Pfeffer, gemahlen']) {
            expect(test(name), name).toBe(true);
        }
        for (const name of ['Zuckerschoten', 'Puderzucker', 'Olivenöl', 'Pfeffer', 'gesalzene Butter', '']) {
            expect(test(name), name).toBe(false);
        }
    });

    it('takes signs as they are, parts of words in Chinese, and no setting as none', () => {
        expect(stapleTest('a.c')('abc')).toBe(false);
        expect(stapleTest('(')('x')).toBe(false);
        expect(stapleTest('盐，糖')('海盐')).toBe(true);
        for (const none of [undefined, null, 5, '', ' , ']) {
            expect(stapleTest(none)('Salz'), String(none)).toBe(false);
        }
    });
});

describe('transfer', () => {
    beforeEach(() => void vi.useFakeTimers());
    afterEach(() => void vi.useRealTimers());

    it('writes one item after the other, each once it is confirmed', async () => {
        const socket = withTarget();
        const result = transfer(socket, ID, ['Salz', 'Butter']);
        await vi.advanceTimersByTimeAsync(0);
        expect(socket.written).toEqual([[ID, 'Salz']]);
        await vi.advanceTimersByTimeAsync(1000);
        expect(await result).toBe('confirmed');
        expect(socket.written).toEqual([
            [ID, 'Salz'],
            [ID, 'Butter'],
        ]);
    });

    it('writes everything to a target that does not confirm, and waits only once', async () => {
        const socket = withTarget();
        socket.confirms = () => false;
        const result = transfer(socket, ID, ['Salz', 'Butter', 'Mehl']);
        await vi.advanceTimersByTimeAsync(CONFIRM_MS + 500);
        expect(await result).toBe('sent');
        expect(socket.written).toHaveLength(3);
    });

    it('stops when the state is missing or cannot be written', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const missing = fakeSocket();
        expect(await transfer(missing, ID, ['Salz'])).toBe('missing');
        expect(missing.written).toEqual([]);
        const denied = withTarget();
        denied.getObject = () => Promise.reject(new Error('permissionError'));
        denied.setState = () => Promise.reject(new Error('permissionError'));
        expect(await transfer(denied, ID, ['Salz', 'Mehl'])).toEqual({ failed: 'Salz' });
        expect(warn).toHaveBeenCalledTimes(1);
        warn.mockRestore();
    });
});

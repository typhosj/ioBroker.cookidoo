import { afterEach, describe, expect, it, vi } from 'vitest';

import { HOLD_MS, ShoppingList } from './CookidooShoppingList';
import { type FakeSocket, fakeSocket } from './test/fakeSocket';
import { button, mount, settle, type } from './test/mount';

const ID = 'cookidoo.0.shoppingList.json';
const list = (milk = false): string =>
    JSON.stringify([
        { id: 'm', name: 'Milk', quantity: 1, unit: 'l', checked: milk, kind: 'additional' },
        { id: 'f', name: 'Flour', quantity: 500, unit: 'g', checked: false, kind: 'ingredient' },
    ]);
const rows = (): string[] =>
    [...document.querySelectorAll('[role="checkbox"]')].map(
        row => `${row.getAttribute('aria-checked') === 'true' ? 'x' : '-'} ${row.textContent?.replace('✓', '')}`,
    );
const row = (name: string): HTMLButtonElement =>
    [...document.querySelectorAll<HTMLButtonElement>('[role="checkbox"]')].find(r => r.textContent?.includes(name))!;
const show = (socket: FakeSocket, props = {}, frame = {}): Promise<HTMLElement> =>
    mount(
        socket,
        <ShoppingList
            hideChecked={false}
            showClear
            {...props}
        />,
        frame,
    );

afterEach(() => vi.useRealTimers());

describe('ShoppingList', () => {
    it('ticks at once, sends the ID and moves the item to the bottom', async () => {
        const socket = fakeSocket({ 'shoppingList.json': list() });
        await show(socket);
        expect(rows()).toEqual(['- 1 l Milk', '- 500 g Flour']);
        await settle(() => row('Milk').click());
        expect(rows()).toEqual(['- 500 g Flour', 'x 1 l Milk']);
        expect(socket.sent).toEqual([
            { instance: 'cookidoo.0', command: 'shoppingList.checkItem', data: { item: 'm' } },
        ]);
        await settle(() => socket.emit(ID, list(true)));
        await settle(() => row('Milk').click());
        expect(socket.sent[1].command).toBe('shoppingList.uncheckItem');
    });

    it('takes a failed tick back and shows why', async () => {
        const socket = fakeSocket({ 'shoppingList.json': list() });
        socket.answer = () => ({ ok: false, error: 'not found' });
        const container = await show(socket);
        await settle(() => row('Milk').click());
        expect(rows()[0]).toBe('- 1 l Milk');
        expect(container.querySelector('[role="alert"]')?.textContent).toBe('vis_2_widgets_cookidoo_error_notFound');
    });

    it('keeps an unanswered tick over an older list and locks the row meanwhile', async () => {
        const socket = fakeSocket({ 'shoppingList.json': list() });
        let answer: (value: unknown) => void = () => undefined;
        socket.answer = () => new Promise(resolve => (answer = resolve));
        await show(socket);
        await settle(() => row('Milk').click());
        await settle(() => socket.emit(ID, list(false)));
        expect(rows()[1]).toBe('x 1 l Milk');
        expect(row('Milk').disabled).toBe(true);
        await settle(() => answer({ ok: true }));
        expect(row('Milk').disabled).toBe(false);
        await settle(() => socket.emit(ID, list(false)));
        expect(rows()[0]).toBe('- 1 l Milk');
    });

    it('returns to the list when it never shows the confirmed tick', async () => {
        vi.useFakeTimers();
        const socket = fakeSocket({ 'shoppingList.json': list() });
        await show(socket);
        await settle(() => row('Milk').click());
        await settle(() => vi.advanceTimersByTime(HOLD_MS - 1));
        expect(rows()[1]).toBe('x 1 l Milk');
        await settle(() => vi.advanceTimersByTime(1));
        expect(rows()[0]).toBe('- 1 l Milk');
    });

    it('adds a trimmed item, clears the field only on success and ignores blanks', async () => {
        const socket = fakeSocket({ 'shoppingList.json': list() });
        const container = await show(socket);
        const field = container.querySelector('input');
        await type(field, '   ');
        expect(button('add').disabled).toBe(true);
        await type(field, ' Bread ');
        socket.answer = () => ({ ok: false, error: 'boom' });
        await settle(() => button('add').click());
        expect(field?.value).toBe(' Bread ');
        expect(container.textContent).toContain('error_other:boom');
        socket.answer = () => ({ ok: true });
        await settle(() => button('add').click());
        expect(socket.sent.at(-1)?.data).toEqual({ name: 'Bread' });
        expect(field?.value).toBe('');
    });

    it('offers to remove only items added by hand', async () => {
        const socket = fakeSocket({ 'shoppingList.json': list() });
        await show(socket);
        expect(() => button('removeItem:Flour')).toThrow();
        await settle(() => button('removeItem:Milk').click());
        expect(socket.sent[0]).toMatchObject({ command: 'shoppingList.removeItem', data: { item: 'm' } });
    });

    it('clears the list only after the question', async () => {
        const socket = fakeSocket({ 'shoppingList.json': list() });
        await show(socket);
        await settle(() => button('clear').click());
        await settle(() => button('cancel').click());
        expect(socket.sent).toEqual([]);
        await settle(() => button('clear').click());
        await settle(() => button('clearNow').click());
        expect(socket.sent[0].command).toBe('shoppingList.clear');
    });

    it('hides ticked items and the clear button when set', async () => {
        const socket = fakeSocket({ 'shoppingList.json': list(true) });
        await show(socket, { hideChecked: true, showClear: false });
        expect(rows()).toEqual(['- 500 g Flour']);
        expect(() => button('clear')).toThrow();
    });

    it('keeps the last values and locks everything while the adapter is offline', async () => {
        const socket = fakeSocket({ 'shoppingList.json': list() });
        const container = await show(socket);
        await settle(() => socket.emit('cookidoo.0.info.connection', false));
        expect(container.textContent).toContain('vis_2_widgets_cookidoo_offline');
        expect(rows()).toHaveLength(2);
        expect([...container.querySelectorAll('button')].every(entry => entry.disabled)).toBe(true);
        await settle(() => socket.emit('cookidoo.0.info.connection', true));
        expect(row('Milk').disabled).toBe(false);
        await settle(() => socket.disconnect());
        expect(row('Milk').disabled).toBe(true);
        socket.emit(ID, list(true));
        await settle(() => socket.reconnect());
        expect(rows()[1]).toBe('x 1 l Milk');
    });

    it('names the setting when the area is off and survives broken data', async () => {
        const off = await show(fakeSocket());
        expect(off.textContent).toBe('vis_2_widgets_cookidoo_area_shoppingList');
        const broken = await show(fakeSocket({ 'shoppingList.json': '{' }));
        expect(broken.querySelectorAll('[role="checkbox"]')).toHaveLength(0);
    });

    it('shows samples in the editor and sends nothing', async () => {
        const socket = fakeSocket();
        const container = await show(socket, {}, { editMode: true });
        expect(rows().length).toBeGreaterThan(0);
        await settle(() => container.querySelectorAll('button').forEach(entry => entry.click()));
        expect(socket.sent).toEqual([]);
    });
});

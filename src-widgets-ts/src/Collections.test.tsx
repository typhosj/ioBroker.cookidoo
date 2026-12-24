import { describe, expect, it } from 'vitest';

import { Recipes } from './CookidooRecipes';
import { type FakeSocket, fakeSocket } from './test/fakeSocket';
import { button, mount, settle, type } from './test/mount';

const recipe = (id: string): object => ({ id, title: `Recipe ${id}`, image: null });
const custom = (inA: string[], inB: string[]): string =>
    JSON.stringify([
        { id: 'A', title: 'Pasta', chapters: [{ title: '', recipes: inA.map(recipe) }] },
        { id: 'B', title: 'Pizza', chapters: [{ title: '', recipes: inB.map(recipe) }] },
    ]);
const writes = (socket: FakeSocket): unknown[] =>
    socket.sent
        .filter(entry => entry.command.startsWith('collections.'))
        .map(({ command, data }) => [command.replace('collections.', ''), data]);
const submit = (field: Element | null): Promise<void> =>
    settle(() => {
        field?.closest('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

// Opens the recipe of the list of own recipes and its collections.
const openPicker = async (socket: FakeSocket): Promise<HTMLElement> => {
    const container = await mount(socket, <Recipes tabs={['own']} />);
    await settle(() => container.querySelector<HTMLElement>('button')?.click());
    await settle(() => button('tab_collections').click());
    return document.querySelector<HTMLElement>('[role="dialog"]')!;
};
const boxes = (dialog: HTMLElement): HTMLInputElement[] => [
    ...dialog.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
];
const ticks = (dialog: HTMLElement): boolean[] => boxes(dialog).map(box => box.checked);
const field = (root: HTMLElement): HTMLInputElement | null => root.querySelector('input:not([type="checkbox"])');

describe('CollectionPicker', () => {
    const start = (): FakeSocket =>
        fakeSocket({ 'recipes.json': JSON.stringify([recipe('r1')]), 'collections.custom': custom(['r1'], ['r11']) });

    it('moves a recipe with a tick in one collection and none in the other', async () => {
        const socket = start();
        const dialog = await openPicker(socket);
        expect(ticks(dialog)).toEqual([true, false]);
        await settle(() => boxes(dialog)[1].click());
        expect(ticks(dialog)).toEqual([true, true]);
        await settle(() => boxes(dialog)[0].click());
        expect(ticks(dialog)).toEqual([false, true]);
        expect(writes(socket)).toEqual([
            ['addRecipe', { collection: 'B', recipe: 'r1' }],
            ['removeRecipe', { collection: 'A', recipe: 'r1' }],
        ]);
        // What the adapter reads counts in the end.
        await settle(() => socket.emit('cookidoo.0.collections.custom', custom([], [])));
        expect(ticks(dialog)).toEqual([false, false]);
    });

    it('keeps the tick and shows the error when a command fails', async () => {
        const socket = start();
        const dialog = await openPicker(socket);
        socket.answer = () => ({ ok: false, error: 'not found' });
        await settle(() => boxes(dialog)[0].click());
        expect(ticks(dialog)).toEqual([true, false]);
        expect(dialog.querySelector('[role="alert"]')?.textContent).toContain('error_notFound');
    });

    it('creates a collection and puts the recipe in', async () => {
        const socket = start();
        const dialog = await openPicker(socket);
        socket.answer = () => ({ ok: true, id: 'C' });
        await type(field(dialog), '   ');
        await submit(field(dialog));
        expect(writes(socket)).toEqual([]);
        await type(field(dialog), ' Soups ');
        await submit(field(dialog));
        expect(writes(socket)).toEqual([
            ['create', { title: 'Soups' }],
            ['addRecipe', { collection: 'C', recipe: 'r1' }],
        ]);
        expect(field(dialog)?.value).toBe('');
    });

    it('creates once when the ID is missing or adding fails', async () => {
        const socket = start();
        const dialog = await openPicker(socket);
        await type(field(dialog), 'Soups');
        await submit(field(dialog));
        expect(writes(socket)).toEqual([['create', { title: 'Soups' }]]);
        socket.answer = command =>
            command === 'collections.create' ? { ok: true, id: 'C' } : { ok: false, error: 'not found' };
        await type(field(dialog), 'Stews');
        await submit(field(dialog));
        expect(field(dialog)?.value).toBe('');
        expect(dialog.querySelector('[role="alert"]')?.textContent).toContain('error_notFound');
    });

    it('is locked offline', async () => {
        const socket = start();
        const dialog = await openPicker(socket);
        await settle(() => socket.disconnect());
        expect(boxes(dialog).every(box => box.disabled)).toBe(true);
    });

    it('names the area when it is switched off', async () => {
        const off = await openPicker(fakeSocket({ 'recipes.json': JSON.stringify([recipe('r1')]) }));
        expect(off.textContent).toContain('area_collections');
    });

    it('is not offered for an own recipe', async () => {
        const own = JSON.stringify([recipe('01JC1SRPRSW0SHE0AK8GCASABX')]);
        const container = await mount(fakeSocket({ 'recipes.json': own }), <Recipes tabs={['own']} />);
        await settle(() => container.querySelector<HTMLElement>('button')?.click());
        expect(() => button('tab_collections')).toThrow('0 buttons');
    });
});

describe('collections tab', () => {
    const start = (): FakeSocket =>
        fakeSocket({
            'collections.custom': custom(['r1'], []),
            'collections.managed': JSON.stringify([{ id: 'col1', title: 'Theirs', chapters: [] }]),
        });

    it('creates an empty collection', async () => {
        const socket = start();
        const container = await mount(socket, <Recipes tabs={['collections']} />);
        await type(field(container), 'Soups');
        await submit(field(container));
        expect(writes(socket)).toEqual([['create', { title: 'Soups' }]]);
    });

    it('deletes only after the question and goes back to the list', async () => {
        const socket = start();
        await mount(socket, <Recipes tabs={['collections']} />);
        await settle(() => button('Pasta1').click());
        await settle(() => button('deleteCollection').click());
        await settle(() => button('cancel').click());
        expect(writes(socket)).toEqual([]);
        await settle(() => button('deleteCollection').click());
        await settle(() => button('deleteNow').click());
        expect(writes(socket)).toEqual([['remove', { collection: 'A' }]]);
        expect(button('Pizza0')).toBeTruthy();
    });

    it('stays in the collection when deleting fails', async () => {
        const socket = start();
        const container = await mount(socket, <Recipes tabs={['collections']} />);
        socket.answer = () => ({ ok: false, error: 'not found' });
        await settle(() => button('Pasta1').click());
        await settle(() => button('deleteCollection').click());
        await settle(() => button('deleteNow').click());
        expect(button('back')).toBeTruthy();
        expect(container.querySelector('[role="alert"]')).toBeTruthy();
    });

    it('renames, but not to the same or an empty title', async () => {
        const socket = start();
        const container = await mount(socket, <Recipes tabs={['collections']} />);
        await settle(() => button('Pasta1').click());
        await settle(() => button('rename').click());
        expect(field(container)?.value).toBe('Pasta');
        expect(button('save').disabled).toBe(true);
        await type(field(container), ' ');
        expect(button('save').disabled).toBe(true);
        await type(field(container), 'Pizza & Pasta');
        await submit(field(container));
        expect(writes(socket)).toEqual([['rename', { collection: 'A', title: 'Pizza & Pasta' }]]);
        expect(field(container)).toBeNull();
    });

    it('leaves Vorwerk collections alone', async () => {
        await mount(start(), <Recipes tabs={['collections']} />);
        await settle(() => button('Theirs0').click());
        expect(() => button('rename')).toThrow('0 buttons');
        expect(() => button('deleteCollection')).toThrow('0 buttons');
    });
});

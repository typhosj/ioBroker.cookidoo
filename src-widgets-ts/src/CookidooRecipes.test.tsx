import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Recipes, type Tab } from './CookidooRecipes';
import { hueOf } from './RecipePicture';
import { type FakeSocket, fakeSocket } from './test/fakeSocket';
import { button, mount, settle, type } from './test/mount';

const TARGET = '0_userdata.0.list';
const ALL: Tab[] = ['search', 'own', 'collections'];
const hit = (id: string, title: string, image: string | null = null): object => ({ id, title, image });
const OWN = JSON.stringify([
    hit('r1', 'Apple pie', 'https://x/1'),
    hit('r2', 'Bread', 'https://x/2'),
    hit('r3', 'Cake'),
]);
const tiles = (container: HTMLElement): string[] =>
    [...container.querySelectorAll('[data-replacement], img')].map(
        picture => picture.closest('button')?.textContent ?? '',
    );
const titles = (container: HTMLElement): string[] => [...new Set(tiles(container))];
const submit = (container: HTMLElement): Promise<void> =>
    settle(() => {
        container.querySelector('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
const searches = (socket: FakeSocket): unknown[] =>
    socket.sent
        .filter(entry => entry.command === 'search.recipes')
        .map(entry => (entry.data as { query: string }).query);
const openFirst = async (socket: FakeSocket): Promise<HTMLElement> => {
    const container = await mount(socket, <Recipes tabs={['own']} />);
    await settle(() => container.querySelector<HTMLElement>('button')?.click());
    return document.querySelector<HTMLElement>('[role="dialog"]')!;
};

afterEach(() => vi.useRealTimers());

describe('Recipes', () => {
    it('shows six suggestions until something is searched, and again when the field is empty', async () => {
        const socket = fakeSocket();
        socket.answer = command => ({
            ok: true,
            recipes:
                command === 'search.suggestions'
                    ? Array.from({ length: 9 }, (_, index) => hit(`r${index}`, `Idea ${index}`))
                    : [hit('r99', 'Soup')],
        });
        const container = await mount(socket, <Recipes tabs={['search']} />);
        expect(titles(container)).toEqual([0, 1, 2, 3, 4, 5].map(index => `Idea ${index}`));
        await type(container.querySelector('input'), 'so');
        expect(titles(container)).toHaveLength(6);
        await submit(container);
        expect(titles(container)).toEqual(['Soup']);
        await type(container.querySelector('input'), '');
        expect(titles(container)).toHaveLength(6);
    });

    it('stays quiet when the adapter knows no suggestions', async () => {
        const socket = fakeSocket();
        socket.answer = () => ({ ok: false, error: 'unknown command' });
        const container = await mount(socket, <Recipes tabs={['search']} />);
        expect(container.querySelector('[role="alert"]')).toBeNull();
        expect(titles(container)).toEqual([]);
    });

    it('searches while typing, from three characters on and after a pause', async () => {
        vi.useFakeTimers();
        const socket = fakeSocket();
        const container = await mount(socket, <Recipes tabs={['search']} />);
        const input = container.querySelector('input');
        const wait = (ms: number): Promise<void> => settle(() => vi.advanceTimersByTime(ms));
        await type(input, 'so ');
        await wait(1000);
        expect(searches(socket)).toEqual([]);
        await type(input, 'sou');
        await wait(300);
        await type(input, 'soup');
        await wait(399);
        expect(searches(socket)).toEqual([]);
        await wait(1);
        expect(searches(socket)).toEqual(['soup']);
        // Neither a space nor Enter before the pause searches twice.
        await type(input, 'soup ');
        await wait(1000);
        await type(input, 'soups');
        await submit(container);
        await wait(1000);
        expect(searches(socket)).toEqual(['soup', 'soups']);
    });

    it('drops the answer that comes after the field was cleared', async () => {
        const socket = fakeSocket();
        let answer: (value: unknown) => void = () => undefined;
        socket.answer = command =>
            command === 'search.recipes' ? new Promise(resolve => (answer = resolve)) : { ok: true, recipes: [] };
        const container = await mount(socket, <Recipes tabs={['search']} />);
        await type(container.querySelector('input'), 'soup');
        await submit(container);
        await type(container.querySelector('input'), '');
        await settle(() => answer({ ok: true, recipes: [hit('r1', 'Soup')] }));
        expect(titles(container)).toEqual([]);
    });

    it('searches on submit and shows hits or that there are none', async () => {
        const socket = fakeSocket();
        socket.answer = () => ({ ok: true, recipes: [hit('r1', 'Soup'), null] });
        const container = await mount(socket, <Recipes tabs={ALL} />);
        await type(container.querySelector('input'), ' soup ');
        expect(searches(socket)).toEqual([]);
        await submit(container);
        expect(searches(socket)).toEqual(['soup']);
        expect(titles(container)).toEqual(['Soup']);
        socket.answer = () => ({ ok: true, recipes: [] });
        await submit(container);
        expect(container.textContent).toContain('vis_2_widgets_cookidoo_noHits');
    });

    it('searches once on Enter, also from an on-screen keyboard', async () => {
        const socket = fakeSocket();
        const container = await mount(socket, <Recipes tabs={['search']} />);
        const input = container.querySelector('input');
        const press = (init: KeyboardEventInit): KeyboardEvent =>
            new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
        const enter = press({ key: 'Enter' });
        await settle(() => input?.dispatchEvent(enter));
        expect(searches(socket)).toEqual([]);
        await type(input, 'soup');
        await settle(() => input?.dispatchEvent(press({ key: 'p' })));
        await settle(() => input?.dispatchEvent(press({ key: 'Enter', isComposing: true })));
        expect(searches(socket)).toEqual([]);
        const second = press({ key: 'Enter' });
        await settle(() => input?.dispatchEvent(second));
        expect(searches(socket)).toHaveLength(1);
        // Otherwise the browser submits the form as well after a real key.
        expect(second.defaultPrevented).toBe(true);
    });

    it('ignores the answer of an older search', async () => {
        const socket = fakeSocket();
        const answers: Array<(value: unknown) => void> = [];
        socket.answer = command =>
            command === 'search.recipes' ? new Promise(resolve => answers.push(resolve)) : { ok: true, recipes: [] };
        const container = await mount(socket, <Recipes tabs={['search']} />);
        await type(container.querySelector('input'), 'a');
        await submit(container);
        await type(container.querySelector('input'), 'b');
        await submit(container);
        await settle(() => answers[1]({ ok: true, recipes: [hit('r2', 'New')] }));
        await settle(() => answers[0]({ ok: true, recipes: [hit('r1', 'Old')] }));
        expect(titles(container)).toEqual(['New']);
    });

    it('searches with filters, also without a text, and takes ingredients on Enter', async () => {
        vi.useFakeTimers();
        const socket = fakeSocket();
        socket.answer = () => ({ ok: true, recipes: [] });
        const container = await mount(socket, <Recipes tabs={['search']} />);
        const wait = (): Promise<void> => settle(() => vi.advanceTimersByTime(1000));
        const sent = (): unknown[] =>
            socket.sent.filter(entry => entry.command === 'search.recipes').map(entry => entry.data);
        await settle(() => button('filters').click());
        await settle(() => button('ownLanguage').click());
        await wait();
        // The language alone is no search.
        expect(sent()).toEqual([]);
        await settle(() => button('≤ 30 min').click());
        await wait();
        expect(sent()).toEqual([{ maxMinutes: 30, ownLanguage: true }]);
        expect(container.textContent).not.toContain('ingredientNames');
        const ingredients = container.querySelectorAll('input')[1];
        await type(ingredients, 'carrots, , leek ');
        await wait();
        expect(sent()).toHaveLength(1);
        await submit(container);
        await wait();
        expect(sent().slice(1)).toEqual([{ ingredients: ['carrots', 'leek'], maxMinutes: 30, ownLanguage: true }]);
        expect(container.textContent).toContain('ingredientNames');
        await settle(() => button('≤ 30 min').click());
        await type(ingredients, '');
        await wait();
        // Nothing is left to search for.
        expect(sent()).toHaveLength(2);
        expect(container.textContent).not.toContain('noHits');
    });

    it('filters own recipes and hides the tab bar with one tab', async () => {
        const container = await mount(fakeSocket({ 'recipes.json': OWN }), <Recipes tabs={['own']} />);
        expect(container.querySelector('[role="group"]')).toBeNull();
        expect(titles(container)).toEqual(['Apple pie', 'Bread', 'Cake']);
        await type(container.querySelector('input'), 'BRE');
        expect(titles(container)).toEqual(['Bread']);
    });

    it('opens a collection with its chapters and goes back', async () => {
        const chapters = [{ title: 'Sweet', recipes: [hit('r3', 'Cake')] }];
        const socket = fakeSocket({
            'collections.custom': JSON.stringify([{ id: 'a', title: 'Mine', chapters }]),
            'collections.managed': JSON.stringify([{ id: 'b', title: 'Theirs', chapters: [] }]),
        });
        const container = await mount(socket, <Recipes tabs={ALL} />);
        await settle(() => button('tab_collections').click());
        await settle(() => button('Mine1').click());
        expect(container.querySelector('h3')?.textContent).toBe('Sweet');
        expect(titles(container)).toEqual(['Cake']);
        await settle(() => button('back').click());
        expect(button('Theirs0')).toBeTruthy();
    });

    it('names what is switched off', async () => {
        expect((await mount(fakeSocket(), <Recipes tabs={[]} />)).textContent).toContain('noTabs');
        expect((await mount(fakeSocket(), <Recipes tabs={['own']} />)).textContent).toContain('area_recipes');
        const collections = await mount(fakeSocket(), <Recipes tabs={['collections']} />);
        expect(collections.textContent).toContain('area_collections');
    });
});

describe('RecipePicture', () => {
    it('replaces only the picture that fails and tries it again after a reconnect', async () => {
        const socket = fakeSocket({ 'recipes.json': OWN });
        const container = await mount(socket, <Recipes tabs={['own']} />);
        const [first, second] = container.querySelectorAll('img');
        await settle(() => {
            first.dispatchEvent(new Event('load'));
            second.dispatchEvent(new Event('error'));
        });
        expect(container.querySelectorAll('img')).toHaveLength(1);
        // Bread failed, Cake has no picture.
        expect(container.querySelectorAll('[data-replacement]')).toHaveLength(2);
        await settle(() => socket.disconnect());
        await settle(() => socket.reconnect());
        expect(container.querySelectorAll('img')).toHaveLength(2);
        expect(first.isConnected).toBe(true);
    });

    it('shows a drawing for every recipe when no picture loads', async () => {
        const container = await mount(fakeSocket({ 'recipes.json': OWN }), <Recipes tabs={['own']} />);
        await settle(() => container.querySelectorAll('img').forEach(img => img.dispatchEvent(new Event('error'))));
        expect(container.querySelectorAll('img')).toHaveLength(0);
        expect(container.querySelectorAll('[data-replacement]')).toHaveLength(3);
        expect(hueOf('r1')).toBe(hueOf('r1'));
        // Neighbours in a list often have IDs that differ in the last digit only.
        expect(Math.abs(hueOf('r1') - hueOf('r2'))).toBeGreaterThan(60);
    });
});

describe('RecipeDialog', () => {
    const details = {
        ok: true,
        recipe: {
            ...hit('r1', 'Apple pie'),
            url: 'https://cookidoo.de/r1',
            totalTime: 3600,
            servings: 4,
            ingredients: [
                {
                    title: '',
                    items: [
                        { name: 'Apples', quantity: 2, quantityTo: 3, optional: false, alternative: { name: 'Pears' } },
                        { name: 'Nuts', optional: true },
                    ],
                },
            ],
        },
    };

    it('shows the ingredients and a safe link', async () => {
        const socket = fakeSocket({ 'recipes.json': OWN });
        socket.answer = () => details;
        const dialog = await openFirst(socket);
        expect(socket.sent).toEqual([{ instance: 'cookidoo.0', command: 'recipes.details', data: { recipe: 'r1' } }]);
        expect([...dialog.querySelectorAll('li')].map(line => line.textContent)).toEqual([
            '2–3 Apples vis_2_widgets_cookidoo_or:Pears',
            'Nuts (vis_2_widgets_cookidoo_optional)',
        ]);
        expect(dialog.querySelector('a')?.rel).toContain('noopener');
        expect(dialog.querySelector('a')?.href).toBe('https://cookidoo.de/r1');
    });

    it.each([
        [true, 0],
        [false, 1],
        [undefined, 1],
    ])('with hideLink %s shows %i links', async (hideLink, count) => {
        const socket = fakeSocket({ 'recipes.json': OWN });
        socket.answer = () => details;
        const container = await mount(
            socket,
            <Recipes
                tabs={['own']}
                hideLink={hideLink}
            />,
        );
        await settle(() => container.querySelector<HTMLButtonElement>('button:has(img)')?.click());
        const dialog = document.querySelector('[role="dialog"]');
        expect(dialog?.querySelectorAll('li')).toHaveLength(2);
        expect(dialog?.querySelectorAll('a')).toHaveLength(count);
    });

    it('keeps title and actions without details, and loads them after a reconnect', async () => {
        const socket = fakeSocket({ 'recipes.json': OWN });
        socket.answer = () => ({ ok: false, error: 'unknown command' });
        const dialog = await openFirst(socket);
        expect(dialog.textContent).toContain('Apple pie');
        expect(dialog.textContent).toContain('noDetails');
        expect(dialog.querySelector('a')).toBeNull();
        expect(button('addToList').disabled).toBe(false);
        socket.answer = () => details;
        await settle(() => socket.disconnect());
        expect(button('addToList').disabled).toBe(true);
        await settle(() => socket.reconnect());
        expect(dialog.querySelectorAll('li')).toHaveLength(2);
        expect(dialog.textContent).not.toContain('noDetails');
    });

    it('plans for a day and puts the ingredients on the list', async () => {
        const socket = fakeSocket({ 'recipes.json': OWN });
        const dialog = await openFirst(socket);
        await settle(() => button('addToList').click());
        expect(socket.sent.at(-1)).toMatchObject({ command: 'shoppingList.addRecipe', data: { recipe: 'r1' } });
        expect(dialog.textContent).toContain('addedToList');
        await settle(() => button('plan').click());
        await settle(() => button('today').click());
        const sent = socket.sent.at(-1);
        expect(sent?.command).toBe('calendar.addRecipe');
        expect((sent?.data as { date: string }).date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        expect(dialog.textContent).toContain('planned:');
        await settle(() => button('plan').click());
        await type(dialog.querySelector('input'), '2001-01-01');
        expect(button('planDay').disabled).toBe(true);
    });

    it('leaves out the shopping list when the setting hides it', async () => {
        const socket = fakeSocket({ 'recipes.json': OWN });
        const container = await mount(
            socket,
            <Recipes
                tabs={['own']}
                hideAddToList
            />,
        );
        await settle(() => container.querySelector<HTMLElement>('button')?.click());
        expect(() => button('addToList')).toThrow('0 buttons');
        expect(button('plan').disabled).toBe(false);
    });

    it('shows difficulty, category and nutrition', async () => {
        const socket = fakeSocket({ 'recipes.json': OWN });
        const values = [
            { type: 'fat', value: 14.98, unit: 'g' },
            { type: 'kJ', value: 980, unit: 'kJ' },
            { type: 'kcal', value: 235, unit: 'kcal' },
        ];
        const nutrition = { quantity: 1, unit: 'portion', values };
        socket.answer = () => ({
            ok: true,
            recipe: { ...details.recipe, difficulty: 'easy', categories: ['Cakes'], nutrition },
        });
        const text = (await openFirst(socket)).textContent;
        expect(text).toContain('vis_2_widgets_cookidoo_difficulty_easy · Cakes');
        expect(text).toContain('nutritionPer:1 portion 235 kcal · vis_2_widgets_cookidoo_fat 14.98 g');
        expect(text).not.toContain('980');
    });

    const choose = async (socket: FakeSocket, id = TARGET): Promise<HTMLElement> => {
        const container = await mount(
            socket,
            <Recipes
                tabs={['own']}
                target={{ id, format: 'nameAmount' }}
            />,
        );
        await settle(() => container.querySelector<HTMLElement>('button')?.click());
        await settle(() => button('transfer').click());
        return document.querySelector<HTMLElement>('[role="dialog"]')!;
    };
    const boxes = (): HTMLInputElement[] => [...document.querySelectorAll<HTMLInputElement>('[type="checkbox"]')];
    const wait = (ms: number): Promise<void> =>
        act(async () => {
            await vi.advanceTimersByTimeAsync(ms);
        });

    it('writes the chosen ingredients to the target, without optional ones at first', async () => {
        vi.useFakeTimers();
        const socket = fakeSocket({ 'recipes.json': OWN });
        socket.emit(TARGET, '');
        socket.answer = () => details;
        const dialog = await choose(socket);
        expect(boxes().map(box => box.checked)).toEqual([true, false]);
        await settle(() => boxes()[1].click());
        await settle(() => button('vis_2_widgets_cookidoo_transferChosen:2').click());
        await wait(2000);
        expect(socket.written).toEqual([
            [TARGET, 'Apples, 2–3'],
            [TARGET, 'Nuts'],
        ]);
        expect(dialog.textContent).toContain('transferDone:2');
        expect(boxes()).toHaveLength(0);
    });

    it('says when the target does not confirm, is missing or refuses', async () => {
        vi.useFakeTimers();
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const socket = fakeSocket({ 'recipes.json': OWN });
        socket.answer = () => details;
        const dialog = await choose(socket);
        const send = async (): Promise<void> => {
            await settle(() => button('vis_2_widgets_cookidoo_transferChosen:1').click());
            await wait(10_000);
        };
        await send();
        expect(dialog.querySelector('[role="alert"]')?.textContent).toContain(`transferMissing:${TARGET}`);
        socket.emit(TARGET, '');
        const { setState } = socket;
        socket.setState = () => Promise.reject(new Error('permissionError'));
        await send();
        expect(dialog.querySelector('[role="alert"]')?.textContent).toContain('transferFailed:Apples');
        // The choice stays, to try it again.
        expect(boxes().map(box => box.checked)).toEqual([true, false]);
        socket.setState = setState;
        socket.confirms = () => false;
        await send();
        expect(dialog.querySelector('[role="alert"]')).toBeNull();
        expect(dialog.textContent).toContain('transferSent:1');
        vi.restoreAllMocks();
    });

    it('sets apart what is usually at home, not chosen but offered', async () => {
        const socket = fakeSocket({ 'recipes.json': OWN }, { staples: 'salt, apples' });
        socket.emit(TARGET, '');
        socket.answer = () => details;
        const dialog = await choose(socket);
        const titles = (): (string | null)[] => [...dialog.querySelectorAll('h3')].map(title => title.textContent);
        expect(titles()).toEqual(['vis_2_widgets_cookidoo_ingredients', 'vis_2_widgets_cookidoo_usuallyAtHome']);
        expect([...dialog.querySelectorAll('li')].map(entry => entry.textContent?.slice(0, 4))).toEqual([
            'Nuts',
            '2–3 ',
        ]);
        expect(boxes().map(box => box.checked)).toEqual([false, false]);
        await settle(() => boxes()[1].click());
        expect(button('vis_2_widgets_cookidoo_transferChosen:1').disabled).toBe(false);
        // The list itself stays as in the recipe.
        await settle(() => button('transfer').click());
        expect(titles()).toEqual(['vis_2_widgets_cookidoo_ingredients']);
    });

    it('does not offer to choose without a target', async () => {
        const socket = fakeSocket({ 'recipes.json': OWN });
        socket.answer = () => details;
        await openFirst(socket);
        expect(() => button('transfer')).toThrow('0 buttons');
    });

    it('closes on Escape and gives the focus back', async () => {
        const socket = fakeSocket({ 'recipes.json': OWN });
        const container = await mount(socket, <Recipes tabs={['own']} />);
        const tile = container.querySelector<HTMLElement>('button')!;
        tile.focus();
        await settle(() => tile.click());
        expect(document.activeElement?.getAttribute('role')).toBe('dialog');
        await settle(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
        expect(document.querySelector('[role="dialog"]')).toBeNull();
        expect(document.activeElement).toBe(tile);
    });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { applianceOf, chooseAppliance, Cooking } from './CookidooCooking';
import { type FakeSocket, fakeSocket } from './test/fakeSocket';
import { mount, settle } from './test/mount';

const A = 'aaaaaaaaaaaa';
const B = 'bbbbbbbbbbbb';
const NOW = 1_800_000_000_000;
const states = (id: string, values: Record<string, ioBroker.StateValue>): Record<string, ioBroker.StateValue> =>
    Object.fromEntries(Object.entries(values).map(([name, val]) => [`appliances.${id}.${name}`, val]));
const running = {
    status: 'running',
    recipe: 'Soup',
    step: '5/9',
    finishAt: NOW + 65_000,
    temperature: 95,
    targetTemperature: 100,
    messageTitle: 'Hint',
    message: 'Stir',
    lastUpdate: 5,
};
const show = (socket: FakeSocket, props = {}, frame = {}): Promise<HTMLElement> =>
    mount(
        socket,
        <Cooking
            appliance=""
            hideIdle={false}
            {...props}
        />,
        frame,
    );
const timer = (container: HTMLElement): string | undefined =>
    container.querySelector('[role="timer"]')?.textContent ?? undefined;

beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
});
afterEach(() => vi.useRealTimers());

describe('Cooking', () => {
    it('shows recipe, step, temperatures and message and counts down to 0:00', async () => {
        const container = await show(fakeSocket(states(A, running)));
        for (const text of ['Soup', 'step:5/9', '95 °C', 'target:100 °C', 'Hint: Stir']) {
            expect(container.textContent).toContain(text);
        }
        expect(timer(container)).toBe('1:05');
        await settle(() => vi.advanceTimersByTime(5000));
        expect(timer(container)).toBe('1:00');
        await settle(() => vi.advanceTimersByTime(120_000));
        expect(timer(container)).toBe('0:00');
    });

    it('shows no countdown when paused or done, and no old values when stale', async () => {
        const socket = fakeSocket(states(A, running));
        const container = await show(socket);
        for (const status of ['paused', 'done', 'acknowledged']) {
            await settle(() => socket.emit(`cookidoo.0.appliances.${A}.status`, status));
            expect(timer(container)).toBeUndefined();
            expect(container.textContent).toContain(`status_${status}`);
        }
        await settle(() => socket.emit(`cookidoo.0.appliances.${A}.status`, 'stale'));
        expect(container.textContent).toBe('vis_2_widgets_cookidoo_stale');
    });

    it('survives missing and malformed values', async () => {
        const odd = { status: 'running', recipe: 5, step: true, finishAt: 'x', temperature: 'hot', message: 7 };
        const container = await show(fakeSocket(states(A, odd)));
        expect(timer(container)).toBeUndefined();
        expect(container.textContent).not.toContain('°C');
    });

    it('takes the appliance with the newest message unless one is set', async () => {
        const both = { ...states(A, running), ...states(B, { ...running, recipe: 'Cake', lastUpdate: 9 }) };
        expect((await show(fakeSocket(both))).textContent).toContain('Cake');
        expect((await show(fakeSocket(both), { appliance: A })).textContent).toContain('Soup');
        expect(chooseAppliance([], '', () => 0)).toBeUndefined();
        expect(chooseAppliance([A], B, () => 0)).toBeUndefined();
        expect(applianceOf(`cookidoo.0.appliances.${A}.status`)).toBe(A);
        expect(applianceOf(` ${A} `)).toBe(A);
        for (const bad of [undefined, 5, '', 'x', `${A}a`, 'cookidoo.0.appliances']) {
            expect(applianceOf(bad)).toBe('');
        }
    });

    it('finds an appliance that appears later', async () => {
        const socket = fakeSocket();
        const container = await show(socket);
        expect(container.textContent).toBe('vis_2_widgets_cookidoo_idle');
        for (const [id, val] of Object.entries(states(A, running))) {
            socket.emit(`cookidoo.0.${id}`, val);
        }
        await settle(() => vi.advanceTimersByTime(60_000));
        expect(container.textContent).toContain('Soup');
    });

    it('hides only while idle, and never in the editor', async () => {
        const socket = fakeSocket(states(A, { ...running, status: 'idle' }));
        const container = await show(socket, { hideIdle: true });
        const frame = container.firstElementChild as HTMLElement;
        expect(frame.style.display).toBe('none');
        await settle(() => socket.emit(`cookidoo.0.appliances.${A}.status`, 'running'));
        expect(frame.style.display).toBe('flex');
        const editor = await show(fakeSocket(), { hideIdle: true }, { editMode: true });
        expect((editor.firstElementChild as HTMLElement).style.display).toBe('flex');
        expect(editor.textContent).toContain('Minestrone');
    });
});

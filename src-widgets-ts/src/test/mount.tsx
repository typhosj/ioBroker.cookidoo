import type React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach } from 'vitest';

import { Kitchen, type KitchenProps } from '../Kitchen';
import { type FakeSocket, INSTANCE } from './fakeSocket';

const mounted: Array<() => void> = [];

afterEach(() => {
    mounted.splice(0).forEach(unmount => unmount());
    document.body.innerHTML = '';
});

/**
 * Runs fn inside an async act(), so effects and pending promises settle before the test reads the DOM.
 *
 * @param fn Renders, emits or clicks
 * @returns Resolves once React is done
 */
export function settle(fn: () => void = () => undefined): Promise<void> {
    return act(async () => {
        fn();
        for (let i = 0; i < 10; i++) {
            await Promise.resolve();
        }
    });
}

/**
 * Renders the content of a widget in its frame.
 *
 * @param socket The socket
 * @param children The content
 * @param props Changes to the props of the frame
 * @returns The element around the widget
 */
export async function mount(
    socket: FakeSocket,
    children: React.ReactNode,
    props: Partial<KitchenProps> = {},
): Promise<HTMLElement> {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    await settle(() =>
        root.render(
            <Kitchen
                socket={socket}
                instance={INSTANCE}
                language="en"
                editMode={false}
                {...props}
            >
                {children}
            </Kitchen>,
        ),
    );
    mounted.push(() => act(() => root.unmount()));
    return container;
}

/**
 * A button by its label or text. The stand-in for t() returns the key.
 *
 * @param name Key without prefix, or plain text
 * @returns The button
 */
export function button(name: string): HTMLButtonElement {
    const found = [...document.querySelectorAll('button')].filter(entry =>
        [entry.getAttribute('aria-label'), entry.textContent].some(
            text => text === name || text === `vis_2_widgets_cookidoo_${name}`,
        ),
    );
    if (found.length !== 1) {
        throw new Error(`${found.length} buttons "${name}"`);
    }
    return found[0];
}

/**
 * Types into a field.
 *
 * @param field The field
 * @param value Its new value
 * @returns Resolves once React is done
 */
export function type(field: HTMLInputElement | null, value: string): Promise<void> {
    return settle(() => {
        // React tracks the value on the element; the setter of the prototype gets past that.
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, value);
        field?.dispatchEvent(new Event('input', { bubbles: true }));
    });
}

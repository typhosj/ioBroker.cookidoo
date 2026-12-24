import React from 'react';
import { describe, expect, it, vi } from 'vitest';

import { Dialog } from './Dialog';
import { Field } from './Field';
import { fakeSocket } from './test/fakeSocket';
import { mount, settle } from './test/mount';

const nothing = (): void => undefined;
const labelOf = (container: HTMLElement): HTMLElement => container.querySelector('label span')!;

describe('Field', () => {
    it('moves the label up for content, for the focus and for a date', async () => {
        const show = (type: string, value: string): Promise<HTMLElement> =>
            mount(
                fakeSocket(),
                <Field
                    type={type}
                    label="Name"
                    value={value}
                    onChange={nothing}
                />,
                { colors: { fieldLabel: '#b9d4e2', fieldActive: '#9bdcf3' } },
            );
        const empty = await show('text', '');
        expect(labelOf(empty).style.top).toBe('18px');
        expect(labelOf(empty).style.color).toBe('rgb(185, 212, 226)');
        await settle(() => empty.querySelector('input')?.focus());
        expect(labelOf(empty).style.top).toBe('6px');
        expect(labelOf(empty).style.color).toBe('rgb(155, 220, 243)');
        await settle(() => empty.querySelector('input')?.blur());
        expect(labelOf(empty).style.top).toBe('18px');
        expect(labelOf(await show('text', 'a')).style.top).toBe('6px');
        expect(labelOf(await show('date', '')).style.top).toBe('6px');
    });

    it('submits its form once on a scripted Enter, and does nothing without a form', async () => {
        const onSubmit = vi.fn((event: React.FormEvent) => event.preventDefault());
        const field = (
            <Field
                label="Name"
                value="a"
                onChange={nothing}
            />
        );
        const enter = (container: HTMLElement, init: KeyboardEventInit = {}): Promise<void> =>
            settle(() =>
                container
                    .querySelector('input')
                    ?.dispatchEvent(
                        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init }),
                    ),
            );
        const inForm = await mount(fakeSocket(), <form onSubmit={onSubmit}>{field}</form>);
        await enter(inForm, { isComposing: true });
        expect(onSubmit).not.toHaveBeenCalled();
        await enter(inForm);
        expect(onSubmit).toHaveBeenCalledTimes(1);
        await enter(await mount(fakeSocket(), field));
        expect(onSubmit).toHaveBeenCalledTimes(1);
    });
});

describe('Dialog', () => {
    it('takes the font of the widget, although it hangs on the body', async () => {
        const style = document.createElement('style');
        style.textContent = '.view div { font-family: Kitchen; }';
        document.head.appendChild(style);
        const Opener = (): React.JSX.Element => {
            const [open, setOpen] = React.useState(false);
            return open ? (
                <Dialog
                    title="Soup"
                    onClose={nothing}
                >
                    x
                </Dialog>
            ) : (
                <button onClick={() => setOpen(true)}>open</button>
            );
        };
        const container = await mount(fakeSocket(), <Opener />);
        container.className = 'view';
        await settle(() => container.querySelector('button')?.click());
        expect(document.querySelector<HTMLElement>('[role="dialog"]')?.style.fontFamily).toBe('Kitchen');
        style.remove();
    });
});

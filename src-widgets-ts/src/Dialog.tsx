import type React from 'react';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { t } from './i18n';
import { Button, useKitchen } from './Kitchen';

const TABBABLE = 'button:not([disabled]), [href], input:not([disabled])';

/**
 * A dialog above the whole vis page, closed by button, backdrop or Escape. It takes the focus, keeps it and gives
 * it back.
 *
 * @param props Title, close handler and content
 * @param props.title Header text
 * @param props.onClose Called to close it
 * @param props.children Content
 * @returns The dialog
 */
export function Dialog(props: { title: string; onClose: () => void; children: React.ReactNode }): React.JSX.Element {
    const { look, frame } = useKitchen();
    const { onClose } = props;
    // The dialog hangs on the body, where a font set for the view or the widget does not reach it.
    const [fontFamily] = useState(() => (frame.current ? getComputedStyle(frame.current).fontFamily : undefined));
    const dialogRef = useRef<HTMLDivElement>(null);
    const pressedOnBackdrop = useRef(false);

    useEffect(() => {
        const previous = document.activeElement;
        dialogRef.current?.focus();
        return () => {
            if (previous instanceof HTMLElement && previous.isConnected) {
                previous.focus();
            }
        };
    }, []);

    useEffect(() => {
        const onKey = (event: KeyboardEvent): void => {
            const dialog = dialogRef.current;
            if (!dialog) {
                return;
            }
            if (event.key === 'Escape') {
                onClose();
            } else if (event.key === 'Tab') {
                const items = [...dialog.querySelectorAll<HTMLElement>(TABBABLE)];
                const last = items[items.length - 1];
                const outside = !dialog.contains(document.activeElement);
                const atStart = document.activeElement === items[0] || document.activeElement === dialog;
                if (outside || (event.shiftKey ? atStart : document.activeElement === last)) {
                    event.preventDefault();
                    (event.shiftKey ? last : items[0])?.focus();
                }
            }
        };
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
    }, [onClose]);

    return createPortal(
        <div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-label={props.title}
            tabIndex={-1}
            style={{
                position: 'fixed',
                inset: 0,
                zIndex: 10000,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                background: 'rgba(0, 0, 0, 0.6)',
                outline: 'none',
                fontFamily,
            }}
            // Only a click that also started on the backdrop closes.
            onPointerDown={event => {
                pressedOnBackdrop.current = event.target === event.currentTarget;
            }}
            onClick={event => {
                if (event.target === event.currentTarget && pressedOnBackdrop.current) {
                    onClose();
                }
            }}
        >
            <div
                style={{
                    display: 'flex',
                    flexDirection: 'column',
                    width: 'min(720px, 94vw)',
                    maxHeight: '92vh',
                    overflow: 'hidden',
                    borderRadius: 16,
                    background: look.paper,
                    color: look.text,
                    fontSize: 16,
                }}
            >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 8px 8px 20px' }}>
                    <div style={{ flex: 1, fontSize: 20, fontWeight: 600, overflowWrap: 'anywhere' }}>
                        {props.title}
                    </div>
                    <Button
                        aria-label={t('close')}
                        plain
                        icon="close"
                        onClick={onClose}
                    />
                </div>
                <div style={{ overflowY: 'auto', padding: '0 20px 20px' }}>{props.children}</div>
            </div>
        </div>,
        document.body,
    );
}

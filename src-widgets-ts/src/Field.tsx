import type React from 'react';
import { useState } from 'react';

import { useKitchen } from './Kitchen';

/** Props of Field. */
interface FieldProps extends React.InputHTMLAttributes<HTMLInputElement> {
    /** Text of the label. It stands in the empty field and moves up for the content. */
    label: string;
}

/**
 * A filled text or date field with its label inside.
 *
 * @param props Attributes of the input
 * @param props.label Text of the label
 * @returns The field
 */
export function Field({ label, ...props }: FieldProps): React.JSX.Element {
    const { look } = useKitchen();
    const [focused, setFocused] = useState(false);
    // An empty date field still shows its pattern.
    const raised = focused || !!props.value || props.type === 'date';
    const line = focused ? look.fieldActive : look.border;
    return (
        <label
            style={{
                position: 'relative',
                flex: '1 1 auto',
                minWidth: 0,
                height: 56,
                boxSizing: 'border-box',
                overflow: 'hidden',
                borderRadius: '4px 4px 0 0',
                background: look.field,
                boxShadow: `inset 0 ${focused ? -2 : -1}px ${line}`,
                opacity: props.disabled ? 0.5 : 1,
            }}
        >
            <span
                style={{
                    position: 'absolute',
                    top: raised ? 6 : 18,
                    left: 12,
                    right: 12,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                    color: focused ? look.fieldActive : look.fieldLabel,
                    fontSize: raised ? 12 : 16,
                    lineHeight: raised ? '16px' : '20px',
                    textAlign: 'left',
                    pointerEvents: 'none',
                    transition: 'top 0.15s, font-size 0.15s',
                }}
            >
                {label}
            </span>
            <input
                {...props}
                onFocus={() => setFocused(true)}
                onBlur={() => setFocused(false)}
                // An on-screen keyboard sends Enter as a scripted event, which submits no form by itself.
                onKeyDown={event => {
                    const { form } = event.currentTarget;
                    if (form && event.key === 'Enter' && !event.nativeEvent.isComposing) {
                        event.preventDefault();
                        form.requestSubmit();
                    }
                }}
                style={{
                    width: '100%',
                    height: '100%',
                    boxSizing: 'border-box',
                    margin: 0,
                    padding: '20px 12px 4px',
                    border: 0,
                    outline: 'none',
                    background: 'transparent',
                    color: look.text,
                    // Below 16 px iOS zooms into the page when the field gets the focus.
                    font: 'inherit',
                    fontSize: 16,
                    colorScheme: look.dark ? 'dark' : 'light',
                }}
            />
        </label>
    );
}

import type React from 'react';
import { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react';

import { t } from './i18n';
import { ICONS } from './icons';
import { type Answer, errorKey, runCommand } from './lib/command';
import { isRecord } from './lib/data';
import { useLink } from './lib/hooks';
import type { LinkSocket } from './lib/link';

/** Colours of the vis-2 theme. */
export interface Look {
    /** Dark theme. */
    dark: boolean;
    /** Background of widget and dialog. */
    paper: string;
    /** Background of a day or a recipe on the paper. */
    surface: string;
    /** Text. */
    text: string;
    /** Secondary text. */
    muted: string;
    /** Buttons and highlights. */
    accent: string;
    /** Text on the accent colour. */
    onAccent: string;
    /** Lines. */
    border: string;
    /** Errors. */
    error: string;
    /** Background of buttons without the accent colour. */
    button: string;
    /** Background of text fields. */
    field: string;
    /** Label of text fields. */
    fieldLabel: string;
    /** Label and line of the text field with the focus. */
    fieldActive: string;
}

/** Colour attributes of a widget, raw as saved. */
export interface Colors {
    /** Background of widget and dialog. */
    background?: unknown;
    /** Text. */
    text?: unknown;
    /** Buttons and highlights. */
    accent?: unknown;
    /** Text on the accent colour. */
    onAccent?: unknown;
    /** Background of buttons without the accent colour. */
    button?: unknown;
    /** Background of text fields. */
    field?: unknown;
    /** Label of text fields. */
    fieldLabel?: unknown;
    /** Label and line of the text field with the focus. */
    fieldActive?: unknown;
}

type Rgb = readonly [number, number, number];

const css = (rgb: Rgb): string => `rgb(${rgb.join(', ')})`;

/**
 * Reads a colour attribute. Transparency is dropped: the dialog has the same background and would be see-through.
 *
 * @param value `#rgb`, `#rrggbb`, both also with alpha, `rgb()` or `rgba()`
 * @returns Red, green and blue, or null for anything else
 */
function parseColor(value: unknown): Rgb | null {
    if (typeof value !== 'string') {
        return null;
    }
    const text = value.trim();
    const short = /^#([\da-f])([\da-f])([\da-f])[\da-f]?$/i.exec(text);
    const long = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})(?:[\da-f]{2})?$/i.exec(text);
    const decimal = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*(?:,\s*[\d.]+%?\s*)?\)$/i.exec(text);
    const [, ...parts] = short ?? long ?? decimal ?? [];
    const rgb = parts.map(part => (decimal ? Number(part) : parseInt(short ? part + part : part, 16)));
    return rgb.length === 3 && rgb.every(part => part <= 255) ? [rgb[0], rgb[1], rgb[2]] : null;
}

/**
 * Whether white text is easier to read on a colour than black text (relative luminance of WCAG 2).
 *
 * @param rgb The colour
 * @returns True for a dark colour
 */
function isDark(rgb: Rgb): boolean {
    const [red, green, blue] = rgb.map(part => {
        const share = part / 255;
        return share <= 0.04045 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue < 0.18;
}

/**
 * Takes the colours out of the theme that vis-2 hands to its widgets. Colours set in the widget win, and those that
 * go with them are derived.
 *
 * @param theme `context.theme`
 * @param colors Colour attributes of the widget
 * @returns The colours, with a fallback for each
 */
export function lookOf(theme: unknown, colors: Colors = {}): Look {
    const palette = isRecord(theme) && isRecord(theme.palette) ? theme.palette : {};
    const color = (group: string, name: string, def: string): string => {
        const set = palette[group];
        const value = isRecord(set) ? set[name] : undefined;
        return typeof value === 'string' && value ? value : def;
    };
    const background = parseColor(colors.background);
    const accent = parseColor(colors.accent);
    const dark = background ? isDark(background) : palette.mode === 'dark';
    const ink = parseColor(colors.text) ?? (background ? (dark ? [255, 255, 255] : [33, 33, 33]) : null);
    const look: Look = {
        dark,
        paper: color('background', 'paper', dark ? '#1e1e1e' : '#ffffff'),
        surface: dark ? 'rgba(0, 0, 0, 0.2)' : 'rgba(0, 0, 0, 0.05)',
        text: color('text', 'primary', dark ? '#ffffff' : '#212121'),
        muted: color('text', 'secondary', dark ? '#b5b5b5' : '#616161'),
        accent: color('primary', 'main', '#4c8c5c'),
        onAccent: color('primary', 'contrastText', '#ffffff'),
        border: typeof palette.divider === 'string' ? palette.divider : dark ? '#444444' : '#dddddd',
        error: color('error', 'main', '#d32f2f'),
        button: dark ? 'rgba(255, 255, 255, 0.16)' : 'rgba(0, 0, 0, 0.1)',
        field: dark ? 'rgba(255, 255, 255, 0.09)' : 'rgba(0, 0, 0, 0.06)',
        fieldLabel: '',
        fieldActive: '',
    };
    if (background) {
        look.paper = css(background);
        look.error = dark ? '#ffb4ab' : '#b3261e';
    }
    if (ink) {
        look.text = css(ink);
        look.muted = `rgba(${ink.join(', ')}, 0.75)`;
        look.border = `rgba(${ink.join(', ')}, 0.3)`;
    }
    if (accent) {
        look.accent = css(accent);
        look.onAccent = isDark(accent) ? '#ffffff' : '#212121';
    }
    const [onAccent, button, field, fieldLabel, fieldActive] = [
        colors.onAccent,
        colors.button,
        colors.field,
        colors.fieldLabel,
        colors.fieldActive,
    ].map(parseColor);
    look.onAccent = onAccent ? css(onAccent) : look.onAccent;
    look.button = button ? css(button) : look.button;
    look.field = field ? css(field) : look.field;
    look.fieldLabel = fieldLabel ? css(fieldLabel) : look.muted;
    look.fieldActive = fieldActive ? css(fieldActive) : look.accent;
    return look;
}

/** What every part of a widget needs. */
export interface KitchenContext {
    /** vis-2 socket. */
    socket: LinkSocket;
    /** e.g. `cookidoo.0` */
    instance: string;
    /** vis-2 language. */
    language: string;
    /** Colours. */
    look: Look;
    /** The vis-2 editor is open. */
    editMode: boolean;
    /** Commands can run: adapter online and no editor. */
    canAct: boolean;
    /** Counts the reconnects of the page. */
    epoch: number;
    /** Hides the whole widget. */
    setHidden: (hidden: boolean) => void;
    /** The element of the widget. */
    frame: React.RefObject<HTMLDivElement>;
}

const Context = createContext<KitchenContext | null>(null);

/** The context of the widget around the calling component. */
export function useKitchen(): KitchenContext {
    const context = useContext(Context);
    if (!context) {
        throw new Error('outside of Kitchen');
    }
    return context;
}

/** Props of Kitchen. */
export interface KitchenProps {
    /** vis-2 socket. */
    socket: LinkSocket;
    /** e.g. `cookidoo.0` */
    instance: string;
    /** vis-2 language. */
    language: string;
    /** `context.theme` of vis-2. */
    theme?: unknown;
    /** Colour attributes of the widget. */
    colors?: Colors;
    /** The vis-2 editor is open. */
    editMode: boolean;
    /** Content of the widget. */
    children: React.ReactNode;
}

/**
 * The frame of every widget: colours, scrolling, the notice when the adapter is offline.
 *
 * @param props Socket, instance and content
 * @returns The frame
 */
export function Kitchen(props: KitchenProps): React.JSX.Element {
    const { socket, instance, language, theme, editMode } = props;
    const { online, epoch } = useLink(socket, instance);
    const { background, text, accent, onAccent, button, field, fieldLabel, fieldActive } = props.colors ?? {};
    const look = useMemo(
        () => lookOf(theme, { background, text, accent, onAccent, button, field, fieldLabel, fieldActive }),
        [theme, background, text, accent, onAccent, button, field, fieldLabel, fieldActive],
    );
    const frame = useRef<HTMLDivElement>(null);
    const canAct = online === true && !editMode;
    const [hidden, setHidden] = useState(false);
    const context = useMemo(
        () => ({ socket, instance, language, look, editMode, canAct, epoch, setHidden, frame }),
        [socket, instance, language, look, editMode, canAct, epoch],
    );
    return (
        <Context.Provider value={context}>
            <div
                ref={frame}
                style={{
                    width: '100%',
                    height: '100%',
                    boxSizing: 'border-box',
                    display: hidden ? 'none' : 'flex',
                    flexDirection: 'column',
                    gap: 8,
                    padding: 12,
                    overflow: 'hidden',
                    borderRadius: 12,
                    background: look.paper,
                    color: look.text,
                    fontSize: 16,
                }}
            >
                {online === false && !editMode ? <Notice>{t('offline')}</Notice> : null}
                {props.children}
            </div>
        </Context.Provider>
    );
}

const FADE = 'cookidoo-more';
// Fades the lower edge of a scroller until its end is reached. Keyframes cannot stand in a style attribute.
const fadeSheet = document.createElement('style');
fadeSheet.textContent = `@keyframes ${FADE} {
    0%, 99% { mask-image: linear-gradient(#000 calc(100% - 56px), transparent); }
    100% { mask-image: none; }
}`;
document.head.appendChild(fadeSheet);

/**
 * Style of a part that takes the remaining height and scrolls. The scroll position drives the fade. Without anything to
 * scroll the timeline is inactive, and a browser that knows no scroll timeline ends at once without a fade.
 */
export const scroller: React.CSSProperties = {
    flex: 1,
    minHeight: 0,
    overflowY: 'auto',
    animation: `${FADE} linear both`,
    // After the shorthand, which resets it.
    animationTimeline: 'scroll(self)',
};

/**
 * One line of information or an error.
 *
 * @param props Content
 * @param props.error Draw it as an error
 * @param props.children Text
 * @returns The line
 */
export function Notice(props: { error?: boolean; children: React.ReactNode }): React.JSX.Element {
    const { look } = useKitchen();
    const color = props.error ? look.error : look.muted;
    return (
        <div
            role={props.error ? 'alert' : 'status'}
            style={{
                padding: '8px 12px',
                borderLeft: `4px solid ${color}`,
                color: props.error ? color : look.text,
                textAlign: 'left',
            }}
        >
            {props.children}
        </div>
    );
}

/** How a button looks. */
interface ButtonLook {
    /** Filled with the accent colour. */
    primary?: boolean;
    /** Without a background, for icons in a row or header. */
    plain?: boolean;
    /** Icon before the text; without text the button is round. */
    icon?: keyof typeof ICONS;
}

/**
 * Style of a button, also for a link that looks like one.
 *
 * @param look Colours
 * @param button How it looks
 * @param button.primary Filled with the accent colour
 * @param button.plain Without a background
 * @param button.icon Icon before the text
 * @returns The style
 */
export const buttonStyle = (look: Look, { primary, plain, icon }: ButtonLook = {}): React.CSSProperties => ({
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    flex: 'none',
    minWidth: 44,
    minHeight: 44,
    boxSizing: 'border-box',
    padding: icon ? '0 20px 0 16px' : '0 20px',
    border: 0,
    borderRadius: 22,
    background: primary ? look.accent : plain ? 'transparent' : look.button,
    color: primary ? look.onAccent : look.text,
    font: 'inherit',
    fontSize: 14,
    fontWeight: 500,
    letterSpacing: 0.1,
    textDecoration: 'none',
});

/**
 * An icon in the colour of the text around it.
 *
 * @param props Icon
 * @param props.name Its name
 * @returns The icon
 */
export function Icon(props: { name: keyof typeof ICONS }): React.JSX.Element {
    return (
        <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            width="20"
            height="20"
            fill="currentColor"
            style={{ flex: 'none' }}
        >
            <path d={ICONS[props.name]} />
        </svg>
    );
}

/** Props of Button. */
interface ButtonProps extends ButtonLook, React.ButtonHTMLAttributes<HTMLButtonElement> {}

/**
 * A button large enough for a finger.
 *
 * @param props Attributes of the button
 * @param props.primary Filled with the accent colour
 * @param props.plain Without a background
 * @param props.icon Icon before the text
 * @param props.style Changes to the style
 * @param props.children Text
 * @returns The button
 */
export function Button({ primary, plain, icon, style, children, ...props }: ButtonProps): React.JSX.Element {
    const { look } = useKitchen();
    return (
        <button
            type="button"
            {...props}
            style={{
                ...buttonStyle(look, { primary, plain, icon }),
                ...(children ? {} : { padding: 0 }),
                cursor: props.disabled ? 'default' : 'pointer',
                opacity: props.disabled ? 0.5 : 1,
                ...style,
            }}
        >
            {icon ? <Icon name={icon} /> : null}
            {children}
        </button>
    );
}

/** Runs commands and keeps their state. */
export interface Commander {
    /** A command is running. */
    busy: boolean;
    /** Text of the last error, empty without. */
    error: string;
    /** Runs a command; clears the last error. */
    run(command: string, message: object): Promise<Answer>;
}

/** The commands of one part of a widget. */
export function useCommands(): Commander {
    const { socket, instance } = useKitchen();
    const [running, setRunning] = useState(0);
    const [error, setError] = useState('');
    const run = useCallback(
        async (command: string, message: object): Promise<Answer> => {
            setError('');
            setRunning(previous => previous + 1);
            const answer = await runCommand(socket, instance, command, message);
            setRunning(previous => previous - 1);
            if (!answer.ok) {
                const key = errorKey(answer.error);
                setError(key ? t(key) : t('error_other', answer.error));
            }
            return answer;
        },
        [socket, instance],
    );
    return { busy: running > 0, error, run };
}

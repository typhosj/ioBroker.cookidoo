import type React from 'react';
import { useEffect, useRef, useState } from 'react';
import type { RxRenderWidgetProps, RxWidgetInfo } from '@iobroker/types-vis-2';
import type VisRxWidget from '@iobroker/types-vis-2/visRxWidget';

import { Field } from './Field';
import { t } from './i18n';
import { Button, Kitchen, Notice, scroller, useCommands, useKitchen } from './Kitchen';
import { parseShoppingList, type ShoppingItem } from './lib/data';
import { amount } from './lib/format';
import { useMissing, useStates } from './lib/hooks';
import { SAMPLE_ITEMS } from './sample';
import { colorsOf, createInfo, instanceOf, checkbox, isOn } from './widgetInfo';

/** How long a tick holds after its answer when the list does not change. */
export const HOLD_MS = 15_000;

/** A tick that the list does not show yet. */
interface Tick {
    /** Target of the tick. */
    checked: boolean;
    /** The adapter confirmed it. */
    answered: boolean;
}

/** Props of ShoppingList. */
export interface ShoppingListProps {
    /** Leave ticked items out. */
    hideChecked: boolean;
    /** Offer to empty the list. */
    showClear: boolean;
}

/**
 * The shopping list.
 *
 * @param props Settings
 * @returns The list
 */
export function ShoppingList(props: ShoppingListProps): React.JSX.Element {
    const { socket, instance, language, look, editMode, canAct } = useKitchen();
    const id = `${instance}.shoppingList.json`;
    const state = useStates(socket, [id])[id];
    const missing = useMissing(socket, id, state);
    const { busy, error, run } = useCommands();
    const [name, setName] = useState('');
    const [confirming, setConfirming] = useState(false);
    const [ticks, setTicks] = useState<ReadonlyMap<string, Tick>>(new Map());
    const timers = useRef(new Set<ReturnType<typeof setTimeout>>());

    const known = parseShoppingList(state?.val);
    const items = known ?? (editMode ? SAMPLE_ITEMS : []);

    // A new list replaces the ticks it already contains and those the adapter has confirmed.
    useEffect(() => {
        const checked = new Map(parseShoppingList(state?.val)?.map(item => [item.id, item.checked]));
        setTicks(
            previous =>
                new Map([...previous].filter(([key, tick]) => !tick.answered && checked.get(key) !== tick.checked)),
        );
    }, [state]);
    useEffect(() => {
        const running = timers.current;
        return () => running.forEach(clearTimeout);
    }, []);

    const setTick = (key: string, tick: Tick | null): void =>
        setTicks(previous => {
            const next = new Map(previous);
            if (tick) {
                next.set(key, tick);
            } else {
                next.delete(key);
            }
            return next;
        });

    const toggle = async (item: ShoppingItem): Promise<void> => {
        const checked = !item.checked;
        setTick(item.id, { checked, answered: false });
        const { ok } = await run(checked ? 'shoppingList.checkItem' : 'shoppingList.uncheckItem', { item: item.id });
        if (!ok) {
            setTick(item.id, null);
            return;
        }
        // The list may have arrived before the answer; then there is nothing left to hold.
        setTicks(previous =>
            previous.has(item.id) ? new Map(previous).set(item.id, { checked, answered: true }) : previous,
        );
        const timer = setTimeout(() => {
            timers.current.delete(timer);
            setTick(item.id, null);
        }, HOLD_MS);
        timers.current.add(timer);
    };

    const add = async (event: React.FormEvent): Promise<void> => {
        event.preventDefault();
        const text = name.trim();
        if (text && canAct && !busy && (await run('shoppingList.addItem', { name: text })).ok) {
            setName('');
        }
    };

    const shown = items.map(item => ({ ...item, checked: ticks.get(item.id)?.checked ?? item.checked }));
    const rows = [...shown.filter(item => !item.checked), ...(props.hideChecked ? [] : shown.filter(i => i.checked))];

    if (missing && !editMode) {
        return <Notice>{t('area_shoppingList')}</Notice>;
    }
    return (
        <>
            <form
                style={{ display: 'flex', alignItems: 'center', gap: 8 }}
                onSubmit={event => void add(event)}
            >
                <Field
                    value={name}
                    maxLength={200}
                    label={t('newItem')}
                    disabled={!canAct}
                    onChange={event => setName(event.target.value)}
                />
                <Button
                    primary
                    type="submit"
                    aria-label={t('add')}
                    disabled={!canAct || busy || !name.trim()}
                    icon="add"
                />
            </form>
            {error ? <Notice error>{error}</Notice> : null}
            <div style={scroller}>
                {(known || editMode) && !rows.length ? <Notice>{t('listEmpty')}</Notice> : null}
                {state === undefined && !editMode ? <Notice>{t('loading')}</Notice> : null}
                {rows.map(item => (
                    <div
                        key={item.id}
                        style={{ display: 'flex', alignItems: 'center', borderBottom: `1px solid ${look.border}` }}
                    >
                        <button
                            type="button"
                            role="checkbox"
                            aria-checked={item.checked}
                            disabled={!canAct || ticks.get(item.id)?.answered === false}
                            onClick={() => void toggle(item)}
                            style={{
                                flex: 1,
                                minWidth: 0,
                                minHeight: 52,
                                display: 'flex',
                                alignItems: 'center',
                                gap: 12,
                                padding: '4px 4px',
                                border: 0,
                                background: 'transparent',
                                color: item.checked ? look.muted : look.text,
                                font: 'inherit',
                                textAlign: 'left',
                                cursor: canAct ? 'pointer' : 'default',
                            }}
                        >
                            <span
                                aria-hidden="true"
                                style={{
                                    flex: 'none',
                                    width: 24,
                                    height: 24,
                                    boxSizing: 'border-box',
                                    border: `2px solid ${item.checked ? look.accent : look.muted}`,
                                    borderRadius: 6,
                                    background: item.checked ? look.accent : 'transparent',
                                    color: look.onAccent,
                                    lineHeight: '20px',
                                    textAlign: 'center',
                                }}
                            >
                                {item.checked ? '✓' : ''}
                            </span>
                            <span
                                style={{
                                    overflowWrap: 'anywhere',
                                    textDecoration: item.checked ? 'line-through' : 'none',
                                }}
                            >
                                <span style={{ color: look.muted }}>{amount(item, language)}</span> {item.name}
                            </span>
                        </button>
                        {item.additional ? (
                            <Button
                                aria-label={t('removeItem', item.name)}
                                disabled={!canAct || busy}
                                onClick={() => void run('shoppingList.removeItem', { item: item.id })}
                                plain
                                icon="close"
                                style={{ color: look.muted }}
                            />
                        ) : null}
                    </div>
                ))}
            </div>
            {props.showClear && items.length ? (
                confirming ? (
                    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                        <span style={{ flex: 1 }}>{t('clearQuestion')}</span>
                        <Button onClick={() => setConfirming(false)}>{t('cancel')}</Button>
                        <Button
                            disabled={!canAct || busy}
                            style={{ background: look.error, color: look.paper }}
                            onClick={() => {
                                setConfirming(false);
                                void run('shoppingList.clear', {});
                            }}
                        >
                            {t('clearNow')}
                        </Button>
                    </div>
                ) : (
                    <Button
                        icon="delete"
                        disabled={!canAct || busy}
                        onClick={() => setConfirming(true)}
                    >
                        {t('clear')}
                    </Button>
                )
            ) : null}
        </>
    );
}

const Base: typeof VisRxWidget<Record<string, unknown>> = window.visRxWidget;

/** Shopping list: tick, add and remove items. */
export default class CookidooShoppingList extends Base {
    /** Attributes and name of the widget in the vis-2 editor. */
    static getWidgetInfo(): RxWidgetInfo {
        return createInfo('tplVis2CookidooShoppingList', [checkbox('hideChecked', false), checkbox('showClear', true)]);
    }

    /** Instance access to the static widget info, which vis-2 calls. */
    getWidgetInfo(): RxWidgetInfo {
        return CookidooShoppingList.getWidgetInfo();
    }

    /**
     * Renders the widget.
     *
     * @param props Render props of vis-2
     */
    renderWidgetBody(props: RxRenderWidgetProps): React.JSX.Element {
        super.renderWidgetBody(props);
        const data = this.state.rxData;
        return (
            <Kitchen
                socket={this.props.context.socket}
                instance={instanceOf(data.instance)}
                language={Base.getLanguage()}
                theme={this.props.context.theme}
                colors={colorsOf(data)}
                editMode={!!this.props.editMode}
            >
                <ShoppingList
                    hideChecked={isOn(data.hideChecked, false)}
                    showClear={isOn(data.showClear, true)}
                />
            </Kitchen>
        );
    }
}

import type React from 'react';
import { useEffect, useState } from 'react';
import type { RxRenderWidgetProps, RxWidgetInfo } from '@iobroker/types-vis-2';
import type VisRxWidget from '@iobroker/types-vis-2/visRxWidget';

import { t } from './i18n';
import { Kitchen, Notice, scroller, useKitchen } from './Kitchen';
import { countdown } from './lib/format';
import { type Known, useNow, useStates } from './lib/hooks';
import { SAMPLE_COOKING } from './sample';
import { colorsOf, createInfo, instanceOf, applianceField, checkbox, isOn } from './widgetInfo';

/** States of an appliance the widget reads. */
const FIELDS = [
    'status',
    'recipe',
    'step',
    'finishAt',
    'temperature',
    'targetTemperature',
    'message',
    'messageTitle',
    'lastUpdate',
] as const;
type Values = Partial<Record<(typeof FIELDS)[number], unknown>>;

/** How often the widget looks for appliances: one appears with its first message. */
const LOOK_MS = 60_000;

/**
 * The appliance the setting names.
 *
 * @param value Attribute value, an appliance ID or an object ID below it
 * @returns The 12 characters of the appliance, empty for "the latest one"
 */
export function applianceOf(value: unknown): string {
    return typeof value === 'string'
        ? (/(?:^|\.appliances\.)([a-f0-9]{12})(?:\.|$)/.exec(value.trim())?.[1] ?? '')
        : '';
}

/**
 * The appliance to show: the wanted one, else the one with the newest message.
 *
 * @param ids Known appliances
 * @param wanted Setting
 * @param updated Time of the last message of an appliance
 * @returns Its ID, or undefined
 */
export function chooseAppliance(
    ids: readonly string[],
    wanted: string,
    updated: (id: string) => number,
): string | undefined {
    return wanted ? ids.find(id => id === wanted) : [...ids].sort((a, b) => updated(b) - updated(a))[0];
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const number = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);

/** Props of Cooking. */
export interface CookingProps {
    /** Raw appliance attribute. */
    appliance: unknown;
    /** Show nothing while nothing is cooking. */
    hideIdle: boolean;
}

/** Values of `status` with something to show. */
const ACTIVE = ['running', 'paused', 'done', 'acknowledged'];

/**
 * The live cooking state of an appliance.
 *
 * @param props Settings
 * @returns The state
 */
export function Cooking(props: CookingProps): React.JSX.Element {
    const { socket, instance, language, look, editMode, epoch, setHidden } = useKitchen();
    const prefix = `${instance}.appliances.`;
    const [ids, setIds] = useState<readonly string[] | undefined>(undefined);
    useEffect(() => {
        let closed = false;
        const find = (): void => {
            socket.getObjectView(prefix, `${prefix}\u9999`, 'state').then(
                objects => {
                    const found = Object.keys(objects)
                        .map(id => id.slice(prefix.length).split('.'))
                        .filter(([id, state]) => /^[a-f0-9]{12}$/.test(id) && state === 'status')
                        .map(([id]) => id)
                        .sort();
                    if (!closed) {
                        setIds(previous => (previous?.join() === found.join() ? previous : found));
                    }
                },
                (error: unknown) => console.warn(`cookidoo: cannot list ${prefix}: ${String(error)}`),
            );
        };
        find();
        const timer = setInterval(find, LOOK_MS);
        return () => {
            closed = true;
            clearInterval(timer);
        };
    }, [socket, prefix, epoch]);

    const states = useStates(
        socket,
        (ids ?? []).flatMap(id => FIELDS.map(field => `${prefix}${id}.${field}`)),
    );
    const state = (id: string, field: string): Known => states[`${prefix}${id}.${field}`];
    const chosen = chooseAppliance(
        ids ?? [],
        applianceOf(props.appliance),
        id => number(state(id, 'lastUpdate')?.val) ?? 0,
    );
    const live: Values = chosen ? Object.fromEntries(FIELDS.map(field => [field, state(chosen, field)?.val])) : {};
    const values = editMode && (!chosen || live.status === 'idle') ? SAMPLE_COOKING() : live;

    const status = text(values.status);
    const finishAt = number(values.finishAt);
    const counting = status === 'running' && finishAt !== null;
    const now = useNow(counting ? 1000 : 0);
    const hidden = props.hideIdle && !editMode && status !== 'stale' && !ACTIVE.includes(status);
    useEffect(() => setHidden(hidden), [setHidden, hidden]);

    if (status === 'stale') {
        return <Notice>{t('stale')}</Notice>;
    }
    if (!ACTIVE.includes(status)) {
        return <Notice>{ids === undefined ? t('loading') : t('idle')}</Notice>;
    }
    const degrees = (value: unknown): string => {
        const degree = number(value);
        return degree === null ? '' : `${degree.toLocaleString(language)} °C`;
    };
    const current = degrees(values.temperature);
    const target = degrees(values.targetTemperature);
    const message = [text(values.messageTitle), text(values.message)].filter(Boolean).join(': ');
    return (
        <div style={{ ...scroller, display: 'flex', flexDirection: 'column', gap: 8, textAlign: 'center' }}>
            <div style={{ fontSize: 20, fontWeight: 600, overflowWrap: 'anywhere' }}>{text(values.recipe)}</div>
            <div style={{ color: look.muted }}>
                {[t(`status_${status}`), values.step ? t('step', text(values.step)) : ''].filter(Boolean).join(' · ')}
            </div>
            {counting ? (
                <div
                    role="timer"
                    style={{
                        fontSize: 72,
                        fontWeight: 700,
                        lineHeight: 1.1,
                        fontVariantNumeric: 'tabular-nums',
                        color: look.accent,
                    }}
                >
                    {countdown(finishAt - now)}
                </div>
            ) : null}
            {current || target ? (
                <div style={{ fontSize: 24 }}>
                    {current}
                    {target ? <span style={{ color: look.muted }}> {t('target', target)}</span> : null}
                </div>
            ) : null}
            {message ? <Notice>{message}</Notice> : null}
        </div>
    );
}

const Base: typeof VisRxWidget<Record<string, unknown>> = window.visRxWidget;

/** Live cooking state of a Thermomix TM7. */
export default class CookidooCooking extends Base {
    /** Attributes and name of the widget in the vis-2 editor. */
    static getWidgetInfo(): RxWidgetInfo {
        return createInfo('tplVis2CookidooCooking', [applianceField, checkbox('hideIdle', false)]);
    }

    /** Instance access to the static widget info, which vis-2 calls. */
    getWidgetInfo(): RxWidgetInfo {
        return CookidooCooking.getWidgetInfo();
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
                <Cooking
                    appliance={data.appliance}
                    hideIdle={isOn(data.hideIdle, false)}
                />
            </Kitchen>
        );
    }
}

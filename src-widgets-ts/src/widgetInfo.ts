import type { RxWidgetInfo, RxWidgetInfoAttributesField } from '@iobroker/types-vis-2';

import { I18N_PREFIX } from './i18n';
import type { Colors } from './Kitchen';
import { FORMATS } from './lib/transfer';

const label = (key: string): string => `${I18N_PREFIX}${key}`;
const SET_COLOR = '#4c8c5c';
const CONTROL_COLORS = ['colorOnAccent', 'colorButton', 'colorField', 'colorFieldLabel', 'colorFieldActive'];

/**
 * What the palette shows of each widget. The icons are the shapes of Material Icons (Apache 2.0): Checklist,
 * CalendarMonth, RestaurantMenu and Timer. vis-2 draws a visPrev that is no image URL as HTML.
 */
const PALETTE = {
    tplVis2CookidooShoppingList: {
        name: 'shopping',
        icon: 'M22 7h-9v2h9zm0 8h-9v2h9zM5.54 11 2 7.46l1.41-1.41 2.12 2.12 4.24-4.24 1.41 1.41zm0 8L2 15.46l1.41-1.41 2.12 2.12 4.24-4.24 1.41 1.41z',
        size: { width: 360, height: 480 },
    },
    tplVis2CookidooWeekPlan: {
        name: 'week',
        icon: 'M19 4h-1V2h-2v2H8V2H6v2H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V6c0-1.1-.9-2-2-2m0 16H5V10h14zM9 14H7v-2h2zm4 0h-2v-2h2zm4 0h-2v-2h2zm-8 4H7v-2h2zm4 0h-2v-2h2zm4 0h-2v-2h2z',
        size: { width: 960, height: 420 },
    },
    tplVis2CookidooRecipes: {
        name: 'recipes',
        icon: 'm8.1 13.34 2.83-2.83L3.91 3.5c-1.56 1.56-1.56 4.09 0 5.66zm6.78-1.81c1.53.71 3.68.21 5.27-1.38 1.91-1.91 2.28-4.65.81-6.12-1.46-1.46-4.2-1.1-6.12.81-1.59 1.59-2.09 3.74-1.38 5.27L3.7 19.87l1.41 1.41L12 14.41l6.88 6.88 1.41-1.41L13.41 13z',
        size: { width: 800, height: 560 },
    },
    tplVis2CookidooCooking: {
        name: 'cooking',
        icon: 'M15 1H9v2h6zm-4 13h2V8h-2zm8.03-6.61 1.42-1.42c-.43-.51-.9-.99-1.41-1.41l-1.42 1.42C16.07 4.74 14.12 4 12 4c-4.97 0-9 4.03-9 9s4.02 9 9 9 9-4.03 9-9c0-2.12-.74-4.07-1.97-5.61M12 20c-3.87 0-7-3.13-7-7s3.13-7 7-7 7 3.13 7 7-3.13 7-7 7',
        size: { width: 420, height: 300 },
    },
};

/** Template ID of a widget. */
export type TemplateId = keyof typeof PALETTE;

/**
 * A checkbox that is on by default.
 *
 * @param name Attribute name, also its translation key
 * @param def Default
 * @returns The attribute
 */
export const checkbox = (name: string, def: boolean): RxWidgetInfoAttributesField => ({
    name,
    label: label(name),
    type: 'checkbox',
    default: def,
});

const color = (name: string): RxWidgetInfoAttributesField => ({
    name,
    label: label(name),
    tooltip: label('color_help'),
    type: 'color',
});

/**
 * The colour attributes every widget has.
 *
 * @param data Attributes of the widget
 * @returns The colours, unchecked
 */
export const colorsOf = (data: Record<string, unknown>): Colors => ({
    background: data.colorBackground,
    text: data.colorText,
    accent: data.colorAccent,
    onAccent: data.colorOnAccent,
    button: data.colorButton,
    field: data.colorField,
    fieldLabel: data.colorFieldLabel,
    fieldActive: data.colorFieldActive,
});

/** The state that takes chosen ingredients, empty: none, and how they are written. */
export const targetFields: RxWidgetInfoAttributesField[] = [
    {
        name: 'targetState',
        label: label('targetState'),
        tooltip: label('targetState_help'),
        type: 'id',
        noInit: true,
        noSubscribe: true,
    },
    {
        name: 'targetFormat',
        label: label('targetFormat'),
        tooltip: label('targetFormat_help'),
        type: 'select',
        options: FORMATS.map(value => ({ value, label: label(`format_${value}`) })),
        default: FORMATS[0],
    },
];

/** The appliance of the cooking widget. */
export const applianceField: RxWidgetInfoAttributesField = {
    name: 'appliance',
    label: label('appliance'),
    tooltip: label('appliance_help'),
    type: 'text',
};

/**
 * The widget info every widget of this set shares.
 *
 * @param id Template ID
 * @param fields Attributes besides the instance
 * @returns The widget info
 */
export function createInfo(id: TemplateId, fields: RxWidgetInfoAttributesField[]): RxWidgetInfo {
    const { name, icon, size } = PALETTE[id];
    // The cooking state has neither buttons nor text fields.
    const hasControls = id !== 'tplVis2CookidooCooking';
    return {
        id,
        visSet: 'cookidoo',
        visSetLabel: label('set'),
        visSetColor: SET_COLOR,
        visName: id,
        visWidgetLabel: label(`${name}_widget`),
        visHelp: label(`${name}_widget_help`),
        visPrev: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="30" height="30" fill="${SET_COLOR}"><path d="${icon}"/></svg>`,
        visDefaultStyle: size,
        visAttrs: [
            {
                name: 'common',
                fields: [
                    {
                        name: 'instance',
                        label: label('instance'),
                        type: 'instance',
                        adapter: 'cookidoo',
                        default: 'cookidoo.0',
                    },
                    ...fields,
                ],
            },
            {
                name: 'colors',
                label: label('colors'),
                fields: ['colorBackground', 'colorText', 'colorAccent', ...(hasControls ? CONTROL_COLORS : [])].map(
                    color,
                ),
            },
        ],
    };
}

/**
 * Reads a checkbox; a binding hands it over as text.
 *
 * @param value Attribute value
 * @param def Value of a widget saved without the attribute
 * @returns Whether it is on
 */
export function isOn(value: unknown, def: boolean): boolean {
    return typeof value === 'boolean' ? value : value === 'true' ? true : value === 'false' ? false : def;
}

/**
 * Reads the instance attribute.
 *
 * @param value Attribute value
 * @returns e.g. `cookidoo.0`, also for anything unusable
 */
export function instanceOf(value: unknown): string {
    return typeof value === 'string' && /^cookidoo\.\d{1,3}$/.test(value) ? value : 'cookidoo.0';
}

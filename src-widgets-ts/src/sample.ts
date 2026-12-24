import { t } from './i18n';
import type { DayPlan, Recipe, ShoppingItem } from './lib/data';

/** What the widgets show in the vis-2 editor while there is no data. */
export const SAMPLE_RECIPES: Recipe[] = [
    { id: 'r1', title: 'Minestrone', image: null, totalTime: 2700, rating: 4.6 },
    { id: 'r2', title: 'Risotto', image: null, totalTime: 1800, rating: 4.3 },
    { id: 'r3', title: 'Tiramisu', image: null, totalTime: 5400, rating: 4.8 },
];

export const SAMPLE_ITEMS: ShoppingItem[] = [
    { id: '1', name: 'Risotto', quantity: 320, unit: 'g', checked: false, additional: false },
    { id: '2', name: 'Mascarpone', quantity: 250, unit: 'g', checked: false, additional: true },
    { id: '3', name: 'Espresso', quantity: null, unit: null, checked: true, additional: true },
];

/**
 * A plan with a recipe for today.
 *
 * @param today YYYY-MM-DD
 * @returns The plan
 */
export const sampleWeek = (today: string): DayPlan[] => [{ date: today, recipes: [SAMPLE_RECIPES[0]] }];

/** An appliance that is cooking. */
export const SAMPLE_COOKING = (): Record<string, unknown> => ({
    status: 'running',
    recipe: 'Minestrone',
    step: '5/9',
    finishAt: Date.now() + 245_000,
    temperature: 95,
    targetTemperature: 100,
    messageTitle: '',
    message: t('sampleMessage'),
});

import type React from 'react';
import { useEffect, useState } from 'react';

import { CollectionPicker } from './Collections';
import { Dialog } from './Dialog';
import { Field } from './Field';
import { t } from './i18n';
import { Button, buttonStyle, Icon, Notice, useCommands, useKitchen } from './Kitchen';
import { runCommand } from './lib/command';
import {
    type Ingredient,
    type IngredientLine,
    type Nutrition,
    parseDetails,
    type Recipe,
    type RecipeDetails,
} from './lib/data';
import { addDays, amount, dayLabel, duration, localDay } from './lib/format';
import { useStaples } from './lib/hooks';
import { type Target, transfer, transferItems } from './lib/transfer';
import { RecipePicture } from './RecipePicture';

/** Days offered as buttons. */
const DAYS = 14;
/** The adapter plans at most this far ahead. */
const MAX_DAYS_AHEAD = 365;
/** Cookidoo's names of the nutrition values that are shown, with the key of their text; kcal says it all. */
const NUTRITION = { kcal: '', protein: 'protein', carb2: 'carbohydrates', fat: 'fat', dietaryFibre: 'fibre' };

function nutritionText({ quantity, unit, values }: Nutrition, language: string): string {
    const shown = Object.entries(NUTRITION).flatMap(([type, key]) => {
        const entry = values.find(candidate => candidate.type === type);
        return entry ? [[key && t(key), amount({ quantity: entry.value, unit: entry.unit }, language)]] : [];
    });
    const per = amount({ quantity, unit }, language);
    const text = shown.map(parts => parts.filter(Boolean).join(' ')).join(' · ');
    return text && per ? `${t('nutritionPer', per)} ${text}` : text;
}

/** Props of RecipeDialog. */
export interface RecipeDialogProps {
    /** What the tile knows. */
    recipe: Recipe;
    /** Day of the week plan it was opened from; offers to remove it there. */
    date?: string;
    /** Do not offer the shopping list. */
    hideAddToList?: boolean;
    /** Do not offer the link to Cookidoo, for example on a kiosk tablet. */
    hideLink?: boolean;
    /** State that takes chosen ingredients; not offered without one. */
    target?: Target;
    /** Called to close it. */
    onClose: () => void;
}

/**
 * A recipe with its ingredients, to plan it or to put it on the shopping list.
 *
 * @param props Recipe and close handler
 * @returns The dialog
 */
export function RecipeDialog(props: RecipeDialogProps): React.JSX.Element {
    const { socket, instance, language, look, canAct } = useKitchen();
    const { recipe, date, onClose } = props;
    const { busy, error, run } = useCommands();
    const [details, setDetails] = useState<RecipeDetails | null>(null);
    const [failed, setFailed] = useState(false);
    const [planning, setPlanning] = useState(false);
    const [collecting, setCollecting] = useState(false);
    const [done, setDone] = useState('');
    const isStaple = useStaples(socket, instance);
    // Positions of the ingredients chosen for the target; null while they are not being chosen.
    const [chosen, setChosen] = useState<ReadonlySet<string> | null>(null);
    const [sending, setSending] = useState(false);
    const [refused, setRefused] = useState('');
    const [day, setDay] = useState('');
    const today = localDay(Date.now());

    useEffect(() => {
        if (!canAct || details) {
            return undefined;
        }
        let closed = false;
        setFailed(false);
        void runCommand(socket, instance, 'recipes.details', { recipe: recipe.id }).then(answer => {
            if (!closed) {
                const parsed = answer.ok ? parseDetails(answer.data.recipe) : null;
                setDetails(parsed);
                setFailed(!parsed);
            }
        });
        return () => {
            closed = true;
        };
    }, [socket, instance, recipe.id, canAct, details]);

    const act = async (command: string, message: object, text: string): Promise<boolean> => {
        setDone('');
        const { ok } = await run(command, { recipe: recipe.id, ...message });
        if (ok) {
            setDone(text);
        }
        return ok;
    };
    const plan = (target: string): void => {
        void act('calendar.addRecipe', { date: target }, t('planned', dayLabel(target, language))).then(
            ok => ok && setPlanning(false),
        );
    };
    const lines = (details?.ingredients ?? []).flatMap((group, index) =>
        group.items.map((item, position) => ({ key: `${index} ${position}`, item })),
    );
    const toggle = (key: string): void => {
        const next = new Set(chosen);
        if (!next.delete(key)) {
            next.add(key);
        }
        setChosen(next);
    };
    const send = async ({ id, format }: Target): Promise<void> => {
        const items = transferItems(
            lines.filter(entry => chosen?.has(entry.key)).map(entry => entry.item),
            language,
            format,
        );
        setDone('');
        setRefused('');
        setSending(true);
        const result = await transfer(socket, id, items);
        setSending(false);
        if (result === 'confirmed' || result === 'sent') {
            setChosen(null);
            setDone(t(result === 'sent' ? 'transferSent' : 'transferDone', String(items.length)));
        } else {
            setRefused(result === 'missing' ? t('transferMissing', id) : t('transferFailed', result.failed));
        }
    };
    const target = props.target?.id ? props.target : null;
    const locked = !canAct || busy;
    const dayValid = day >= today && day <= addDays(today, MAX_DAYS_AHEAD);
    const servings = details?.servings
        ? `${details.servings.toLocaleString(language)} ${details.servingsUnit ?? t('servings')}`
        : '';
    const active = duration(details?.activeTime ?? null);
    const total = duration(details?.totalTime ?? recipe.totalTime);
    const facts = [
        total && t('totalTime', total),
        active && t('activeTime', active),
        servings,
        details?.difficulty && t(`difficulty_${details.difficulty}`),
        ...(details?.categories ?? []),
    ].filter(Boolean);
    const nutrition = details?.nutrition ? nutritionText(details.nutrition, language) : '';
    const line = (item: Ingredient): string =>
        [amount(item, language), item.name, item.preparation, item.optional ? `(${t('optional')})` : '']
            .filter(Boolean)
            .join(' ');

    const groups = (details?.ingredients ?? []).map((group, index) => ({
        title: group.title || t('ingredients'),
        rows: group.items.map((item, position) => ({ key: `${index} ${position}`, item })),
    }));
    const atHome = chosen ? lines.filter(({ item }) => isStaple(item.name)) : [];
    // What is usually at home moves to the end while choosing, to be seen at one glance.
    const shown = atHome.length
        ? [
              ...groups.map(group => ({ ...group, rows: group.rows.filter(({ item }) => !isStaple(item.name)) })),
              { title: t('usuallyAtHome'), rows: atHome },
          ].filter(group => group.rows.length)
        : groups;
    const content = (item: IngredientLine): React.JSX.Element => (
        <>
            {line(item)}
            {item.alternative ? <span style={{ color: look.muted }}> {t('or', line(item.alternative))}</span> : null}
        </>
    );

    return (
        <Dialog
            title={details?.title ?? recipe.title}
            onClose={onClose}
        >
            <div style={{ borderRadius: 12, overflow: 'hidden' }}>
                <RecipePicture
                    id={recipe.id}
                    image={details?.image ?? recipe.image}
                />
            </div>
            {facts.length ? <p style={{ color: look.muted }}>{facts.join(' · ')}</p> : null}
            {nutrition ? <p style={{ color: look.muted }}>{nutrition}</p> : null}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, margin: '12px 0' }}>
                <Button
                    primary
                    icon="calendar"
                    disabled={locked}
                    aria-expanded={planning}
                    onClick={() => setPlanning(!planning)}
                >
                    {t('plan')}
                </Button>
                {props.hideAddToList ? null : (
                    <Button
                        icon="cart"
                        disabled={locked}
                        onClick={() => void act('shoppingList.addRecipe', {}, t('addedToList'))}
                    >
                        {t('addToList')}
                    </Button>
                )}
                {target && lines.length ? (
                    <Button
                        icon="cart"
                        disabled={sending}
                        aria-expanded={!!chosen}
                        onClick={() => {
                            setRefused('');
                            setChosen(
                                chosen
                                    ? null
                                    : new Set(
                                          lines
                                              .filter(({ item }) => !item.optional && !isStaple(item.name))
                                              .map(({ key }) => key),
                                      ),
                            );
                        }}
                    >
                        {t('transfer')}
                    </Button>
                ) : null}
                {/^r\d+$/.test(recipe.id) ? (
                    <Button
                        icon="collections"
                        aria-expanded={collecting}
                        onClick={() => setCollecting(!collecting)}
                    >
                        {t('tab_collections')}
                    </Button>
                ) : null}
                {date ? (
                    <Button
                        icon="delete"
                        disabled={locked}
                        onClick={() =>
                            void act('calendar.removeRecipe', { date }, '').then(ok => {
                                if (ok) {
                                    onClose();
                                }
                            })
                        }
                    >
                        {t('removeFromPlan')}
                    </Button>
                ) : null}
                {details?.url && !props.hideLink ? (
                    <a
                        href={details.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        style={buttonStyle(look, { icon: 'open' })}
                    >
                        <Icon name="open" />
                        {t('openCookidoo')}
                    </a>
                ) : null}
            </div>
            {planning ? (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, margin: '12px 0' }}>
                    {Array.from({ length: DAYS }, (_, index) => addDays(today, index)).map(target => (
                        <Button
                            key={target}
                            disabled={locked}
                            onClick={() => plan(target)}
                        >
                            {target === today ? t('today') : dayLabel(target, language)}
                        </Button>
                    ))}
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexBasis: '100%' }}>
                        <Field
                            type="date"
                            label={t('otherDay')}
                            min={today}
                            max={addDays(today, MAX_DAYS_AHEAD)}
                            value={day}
                            onChange={event => setDay(event.target.value)}
                        />
                        <Button
                            disabled={locked || !dayValid}
                            onClick={() => plan(day)}
                        >
                            {t('planDay')}
                        </Button>
                    </div>
                </div>
            ) : null}
            {collecting ? <CollectionPicker recipe={recipe.id} /> : null}
            {error ? <Notice error>{error}</Notice> : null}
            {done ? <Notice>{done}</Notice> : null}
            {refused ? <Notice error>{refused}</Notice> : null}
            {failed ? <Notice>{t('noDetails')}</Notice> : null}
            {details && !details.ingredients ? <Notice>{t('noIngredients')}</Notice> : null}
            {!details && !failed && canAct ? <Notice>{t('loading')}</Notice> : null}
            {shown.map((group, index) => (
                <section key={index}>
                    <h3 style={{ margin: '16px 0 8px', fontSize: 17 }}>{group.title}</h3>
                    <ul style={{ margin: 0, paddingLeft: chosen ? 0 : 20, lineHeight: 1.6 }}>
                        {group.rows.map(({ key, item }) => (
                            <li
                                key={key}
                                style={chosen ? { listStyle: 'none' } : undefined}
                            >
                                {chosen ? (
                                    <label style={{ display: 'flex', alignItems: 'center', gap: 12, minHeight: 44 }}>
                                        <input
                                            type="checkbox"
                                            checked={chosen.has(key)}
                                            disabled={sending}
                                            style={{ flex: 'none', width: 22, height: 22, accentColor: look.accent }}
                                            onChange={() => toggle(key)}
                                        />
                                        <span>{content(item)}</span>
                                    </label>
                                ) : (
                                    content(item)
                                )}
                            </li>
                        ))}
                    </ul>
                </section>
            ))}
            {chosen && target ? (
                <Button
                    primary
                    icon="cart"
                    disabled={sending || !chosen.size}
                    style={{ margin: '12px 0' }}
                    onClick={() => void send(target)}
                >
                    {sending ? t('loading') : t('transferChosen', String(chosen.size))}
                </Button>
            ) : null}
        </Dialog>
    );
}

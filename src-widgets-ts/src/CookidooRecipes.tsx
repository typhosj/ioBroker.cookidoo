import type React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { RxRenderWidgetProps, RxWidgetInfo } from '@iobroker/types-vis-2';
import type VisRxWidget from '@iobroker/types-vis-2/visRxWidget';

import { CollectionActions, NewCollection } from './Collections';
import { Field } from './Field';
import { t } from './i18n';
import { Button, Kitchen, Notice, scroller, useCommands, useKitchen } from './Kitchen';
import { runCommand } from './lib/command';
import { type Collection, parseCollections, parseHits, parseRecipes, type Recipe } from './lib/data';
import { useMissing, useStates } from './lib/hooks';
import { RecipeDialog } from './RecipeDialog';
import { RecipeTile, tileGrid } from './RecipeTile';
import { SAMPLE_RECIPES } from './sample';
import { colorsOf, createInfo, instanceOf, checkbox, isOn } from './widgetInfo';

/** A tab of the recipe widget. */
export type Tab = 'search' | 'own' | 'collections';
const TABS: readonly Tab[] = ['search', 'own', 'collections'];

/** Recipes shown before anything is searched. */
const SUGGESTIONS = 6;
/** From this length on, typing alone searches. */
const MIN_TYPED = 3;
/** Pause in typing that starts the search. */
const TYPING_PAUSE_MS = 400;

/** Props of a tab. */
interface TabProps {
    /** Opens the recipe dialog. */
    onOpen: (recipe: Recipe) => void;
}

function Tiles(props: TabProps & { recipes: readonly Recipe[] }): React.JSX.Element {
    return (
        <div style={tileGrid}>
            {props.recipes.map((recipe, index) => (
                <RecipeTile
                    key={`${recipe.id} ${index}`}
                    recipe={recipe}
                    onOpen={props.onOpen}
                />
            ))}
        </div>
    );
}

function SearchTab(props: TabProps): React.JSX.Element {
    const { socket, instance, canAct, editMode } = useKitchen();
    const { busy, error, run } = useCommands();
    const [query, setQuery] = useState('');
    const [hits, setHits] = useState<Recipe[] | null>(null);
    const [suggestions, setSuggestions] = useState<Recipe[]>([]);
    const latest = useRef(0);
    const searched = useRef('');
    const text = query.trim();

    useEffect(() => {
        if (!canAct) {
            return undefined;
        }
        let closed = false;
        // Without an answer the page stays empty; a real problem shows with the first search.
        void runCommand(socket, instance, 'search.suggestions', {}).then(answer => {
            if (!closed && answer.ok) {
                setSuggestions((parseHits(answer.data.recipes) ?? []).slice(0, SUGGESTIONS));
            }
        });
        return () => {
            closed = true;
        };
    }, [socket, instance, canAct]);

    const search = useCallback(
        async (wanted: string): Promise<void> => {
            searched.current = wanted;
            const turn = ++latest.current;
            const answer = await run('search.recipes', { query: wanted });
            // An older answer never replaces a newer one.
            if (answer.ok && turn === latest.current) {
                setHits(parseHits(answer.data.recipes));
            }
        },
        [run],
    );

    useEffect(() => {
        if (!text) {
            latest.current++;
            searched.current = '';
            setHits(null);
        } else if (canAct && text.length >= MIN_TYPED && text !== searched.current) {
            const timer = setTimeout(() => {
                // Enter was faster.
                if (text !== searched.current) {
                    void search(text);
                }
            }, TYPING_PAUSE_MS);
            return () => clearTimeout(timer);
        }
        return undefined;
    }, [text, canAct, search]);

    const suggested = hits ? [] : editMode ? SAMPLE_RECIPES : suggestions;
    return (
        <>
            <form
                style={{ display: 'flex', alignItems: 'center', gap: 8 }}
                onSubmit={event => {
                    event.preventDefault();
                    if (text && canAct) {
                        void search(text);
                    }
                }}
            >
                <Field
                    type="search"
                    enterKeyHint="search"
                    value={query}
                    maxLength={100}
                    label={t('searchFor')}
                    disabled={!canAct}
                    onChange={event => setQuery(event.target.value)}
                />
                <Button
                    primary
                    icon="search"
                    type="submit"
                    disabled={!canAct || !text}
                >
                    {t('search')}
                </Button>
            </form>
            {error ? <Notice error>{error}</Notice> : null}
            {busy && !hits && !suggested.length ? <Notice>{t('loading')}</Notice> : null}
            <div style={scroller}>
                {hits?.length === 0 && !busy ? <Notice>{t('noHits')}</Notice> : null}
                {suggested.length ? <h3 style={{ margin: '4px 0 8px', fontSize: 17 }}>{t('suggestions')}</h3> : null}
                <Tiles
                    recipes={hits ?? suggested}
                    onOpen={props.onOpen}
                />
            </div>
        </>
    );
}

function OwnTab(props: TabProps): React.JSX.Element {
    const { socket, instance, language, editMode } = useKitchen();
    const id = `${instance}.recipes.json`;
    const state = useStates(socket, [id])[id];
    const missing = useMissing(socket, id, state);
    const [filter, setFilter] = useState('');
    if (missing && !editMode) {
        return <Notice>{t('area_recipes')}</Notice>;
    }
    const all = parseRecipes(state?.val) ?? (editMode ? SAMPLE_RECIPES : null);
    const wanted = filter.trim().toLocaleLowerCase(language);
    const shown = (all ?? []).filter(recipe => recipe.title.toLocaleLowerCase(language).includes(wanted));
    return (
        <>
            <div style={{ display: 'flex', flex: 'none' }}>
                <Field
                    type="search"
                    value={filter}
                    label={t('filter')}
                    onChange={event => setFilter(event.target.value)}
                />
            </div>
            <div style={scroller}>
                {state === undefined && !editMode ? <Notice>{t('loading')}</Notice> : null}
                {all && !shown.length ? <Notice>{t('noHits')}</Notice> : null}
                <Tiles
                    recipes={shown}
                    onOpen={props.onOpen}
                />
            </div>
        </>
    );
}

function CollectionsTab(props: TabProps): React.JSX.Element {
    const { socket, instance, look, editMode } = useKitchen();
    const customId = `${instance}.collections.custom`;
    const managedId = `${instance}.collections.managed`;
    const states = useStates(socket, [customId, managedId]);
    const missing = useMissing(socket, customId, states[customId]);
    const [chosen, setChosen] = useState('');
    if (missing && !editMode) {
        return <Notice>{t('area_collections')}</Notice>;
    }
    const sample: Collection[] = [
        { id: 'sample', title: t('tab_collections'), chapters: [{ title: '', recipes: SAMPLE_RECIPES }] },
    ];
    const custom = parseCollections(states[customId]?.val);
    const managed = parseCollections(states[managedId]?.val);
    const all = custom || managed ? [...(custom ?? []), ...(managed ?? [])] : editMode ? sample : [];
    const collection = all.find(entry => entry.id === chosen);
    if (collection) {
        return (
            <>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <Button
                        icon="back"
                        aria-label={t('back')}
                        onClick={() => setChosen('')}
                    />
                    <strong style={{ overflowWrap: 'anywhere' }}>{collection.title}</strong>
                </div>
                {custom?.includes(collection) ? (
                    <CollectionActions
                        key={collection.id}
                        collection={collection}
                        onDeleted={() => setChosen('')}
                    />
                ) : null}
                <div style={scroller}>
                    {collection.chapters.map((chapter, index) => (
                        <section key={index}>
                            {chapter.title ? (
                                <h3 style={{ margin: '12px 0 8px', fontSize: 17 }}>{chapter.title}</h3>
                            ) : null}
                            <Tiles
                                recipes={chapter.recipes}
                                onOpen={props.onOpen}
                            />
                        </section>
                    ))}
                    {collection.chapters.every(chapter => !chapter.recipes.length) ? (
                        <Notice>{t('noHits')}</Notice>
                    ) : null}
                </div>
            </>
        );
    }
    const loading = states[customId] === undefined && !editMode;
    return (
        <div style={scroller}>
            <NewCollection />
            {loading ? <Notice>{t('loading')}</Notice> : null}
            {!loading && !all.length ? <Notice>{t('noCollections')}</Notice> : null}
            {all.map(entry => (
                <button
                    key={entry.id}
                    type="button"
                    onClick={() => setChosen(entry.id)}
                    style={{
                        display: 'flex',
                        width: '100%',
                        minHeight: 52,
                        alignItems: 'center',
                        gap: 12,
                        padding: '4px 8px',
                        border: 0,
                        borderBottom: `1px solid ${look.border}`,
                        background: 'transparent',
                        color: look.text,
                        font: 'inherit',
                        textAlign: 'left',
                        cursor: 'pointer',
                    }}
                >
                    <span style={{ flex: 1, overflowWrap: 'anywhere' }}>{entry.title}</span>
                    <span style={{ color: look.muted }}>
                        {entry.chapters.reduce((sum, chapter) => sum + chapter.recipes.length, 0)}
                    </span>
                </button>
            ))}
        </div>
    );
}

const CONTENT = { search: SearchTab, own: OwnTab, collections: CollectionsTab };

/**
 * Search, own recipes and collections.
 *
 * @param props Settings
 * @param props.tabs The tabs that are switched on
 * @param props.hideAddToList Do not offer the shopping list in the recipe dialog
 * @param props.hideLink Do not offer the link to Cookidoo in the recipe dialog
 * @returns The widget content
 */
export function Recipes(props: {
    tabs: readonly Tab[];
    hideAddToList?: boolean;
    hideLink?: boolean;
}): React.JSX.Element {
    const { editMode } = useKitchen();
    const [tab, setTab] = useState<Tab>('search');
    const [open, setOpen] = useState<Recipe | null>(null);
    const current = props.tabs.includes(tab) ? tab : props.tabs[0];
    if (!current) {
        return <Notice>{t('noTabs')}</Notice>;
    }
    const Content = CONTENT[current];
    return (
        <>
            {props.tabs.length > 1 ? (
                <div
                    role="group"
                    style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}
                >
                    {props.tabs.map(name => (
                        <Button
                            key={name}
                            aria-pressed={name === current}
                            primary={name === current}
                            icon={name}
                            onClick={() => setTab(name)}
                        >
                            {t(`tab_${name}`)}
                        </Button>
                    ))}
                </div>
            ) : null}
            <Content onOpen={recipe => !editMode && setOpen(recipe)} />
            {open ? (
                <RecipeDialog
                    recipe={open}
                    hideAddToList={props.hideAddToList}
                    hideLink={props.hideLink}
                    onClose={() => setOpen(null)}
                />
            ) : null}
        </>
    );
}

const Base: typeof VisRxWidget<Record<string, unknown>> = window.visRxWidget;

/** Recipe search, own recipes and collections. */
export default class CookidooRecipes extends Base {
    /** Attributes and name of the widget in the vis-2 editor. */
    static getWidgetInfo(): RxWidgetInfo {
        return createInfo('tplVis2CookidooRecipes', [
            checkbox('tabSearch', true),
            checkbox('tabOwn', true),
            checkbox('tabCollections', true),
            checkbox('hideAddToList', false),
            checkbox('hideLink', false),
        ]);
    }

    /** Instance access to the static widget info, which vis-2 calls. */
    getWidgetInfo(): RxWidgetInfo {
        return CookidooRecipes.getWidgetInfo();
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
                <Recipes
                    tabs={TABS.filter(tab => isOn(data[`tab${tab[0].toUpperCase()}${tab.slice(1)}`], true))}
                    hideAddToList={isOn(data.hideAddToList, false)}
                    hideLink={isOn(data.hideLink, false)}
                />
            </Kitchen>
        );
    }
}

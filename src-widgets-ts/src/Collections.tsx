import type React from 'react';
import { useEffect, useState } from 'react';

import { Field } from './Field';
import { t } from './i18n';
import { Button, Notice, useCommands, useKitchen } from './Kitchen';
import { type Collection, parseCollections } from './lib/data';
import { useMissing, useStates } from './lib/hooks';

/** The adapter takes titles up to this length. */
const MAX_TITLE = 100;

/** Props of TitleForm. */
interface TitleFormProps {
    /** Label of the field. */
    label: string;
    /** Text of the button. */
    action: string;
    /** Title to start with. */
    initial?: string;
    /** Nothing can be sent now. */
    locked: boolean;
    /** Takes the title; the field is emptied when it answers true. */
    onSubmit: (title: string) => Promise<boolean>;
}

/**
 * A field for the title of a collection with its button.
 *
 * @param props Texts and submit handler
 * @returns The form
 */
function TitleForm(props: TitleFormProps): React.JSX.Element {
    const { initial = '', locked } = props;
    const [value, setValue] = useState(initial);
    const title = value.trim();
    const ready = !locked && !!title && title !== initial;
    return (
        <form
            style={{ display: 'flex', alignItems: 'center', gap: 8, flexBasis: '100%' }}
            onSubmit={event => {
                event.preventDefault();
                if (ready) {
                    void props.onSubmit(title).then(ok => ok && setValue(''));
                }
            }}
        >
            <Field
                label={props.label}
                maxLength={MAX_TITLE}
                value={value}
                onChange={event => setValue(event.target.value)}
            />
            <Button
                type="submit"
                disabled={!ready}
            >
                {props.action}
            </Button>
        </form>
    );
}

/**
 * Creates an empty collection.
 *
 * @returns The form with its error
 */
export function NewCollection(): React.JSX.Element {
    const { canAct } = useKitchen();
    const { busy, error, run } = useCommands();
    return (
        <>
            <TitleForm
                label={t('newCollection')}
                action={t('create')}
                locked={!canAct || busy}
                onSubmit={async title => (await run('collections.create', { title })).ok}
            />
            {error ? <Notice error>{error}</Notice> : null}
        </>
    );
}

/**
 * Renames or deletes an own collection.
 *
 * @param props Collection
 * @param props.collection The collection
 * @param props.onDeleted Called once it is deleted
 * @returns The buttons
 */
export function CollectionActions(props: { collection: Collection; onDeleted: () => void }): React.JSX.Element {
    const { look, canAct } = useKitchen();
    const { busy, error, run } = useCommands();
    const [mode, setMode] = useState<'rename' | 'delete' | null>(null);
    const { id, title } = props.collection;
    const locked = !canAct || busy;
    const remove = async (): Promise<void> => {
        if ((await run('collections.remove', { collection: id })).ok) {
            props.onDeleted();
        } else {
            setMode(null);
        }
    };
    const rename = async (wanted: string): Promise<boolean> => {
        const { ok } = await run('collections.rename', { collection: id, title: wanted });
        if (ok) {
            setMode(null);
        }
        return ok;
    };
    return (
        <>
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                {mode === 'delete' ? (
                    <>
                        <span style={{ flex: 1 }}>{t('deleteQuestion')}</span>
                        <Button onClick={() => setMode(null)}>{t('cancel')}</Button>
                        <Button
                            disabled={locked}
                            style={{ background: look.error, color: look.paper }}
                            onClick={() => void remove()}
                        >
                            {t('deleteNow')}
                        </Button>
                    </>
                ) : (
                    <>
                        <Button
                            disabled={locked}
                            aria-expanded={mode === 'rename'}
                            onClick={() => setMode(mode ? null : 'rename')}
                        >
                            {t('rename')}
                        </Button>
                        <Button
                            icon="delete"
                            disabled={locked}
                            onClick={() => setMode('delete')}
                        >
                            {t('deleteCollection')}
                        </Button>
                    </>
                )}
                {mode === 'rename' ? (
                    <TitleForm
                        label={t('collectionTitle')}
                        action={t('save')}
                        initial={title}
                        locked={locked}
                        onSubmit={rename}
                    />
                ) : null}
            </div>
            {error ? <Notice error>{error}</Notice> : null}
        </>
    );
}

/**
 * The own collections with a tick where the recipe is in. Moving a recipe is a tick in one and none in the other.
 *
 * @param props Recipe
 * @param props.recipe ID of a Cookidoo recipe
 * @returns The list
 */
export function CollectionPicker(props: { recipe: string }): React.JSX.Element {
    const { socket, instance, look, canAct } = useKitchen();
    const { busy, error, run } = useCommands();
    const stateId = `${instance}.collections.custom`;
    const states = useStates(socket, [stateId]);
    const missing = useMissing(socket, stateId, states[stateId]);
    const value = states[stateId]?.val;
    // What was just changed, until the adapter has read the collections again.
    const [changed, setChanged] = useState<Record<string, boolean>>({});
    useEffect(() => setChanged({}), [value]);
    if (missing) {
        return <Notice>{t('area_collections')}</Notice>;
    }
    const locked = !canAct || busy;
    const put = async (collection: string, wanted: boolean): Promise<void> => {
        const command = wanted ? 'collections.addRecipe' : 'collections.removeRecipe';
        if ((await run(command, { collection, recipe: props.recipe })).ok) {
            setChanged(previous => ({ ...previous, [collection]: wanted }));
        }
    };
    const create = async (title: string): Promise<boolean> => {
        const answer = await run('collections.create', { title });
        // Without an ID the new collection only appears in the list, to be ticked there.
        if (answer.ok && typeof answer.data.id === 'string') {
            await put(answer.data.id, true);
        }
        // Also when adding failed: the collection exists, and a second try would create another one.
        return answer.ok;
    };
    const collections = parseCollections(value) ?? [];
    return (
        <div style={{ margin: '12px 0' }}>
            {states[stateId] === undefined ? <Notice>{t('loading')}</Notice> : null}
            {collections.map(({ id, title, chapters }) => (
                <label
                    key={id}
                    style={{ display: 'flex', alignItems: 'center', gap: 12, minHeight: 44 }}
                >
                    <input
                        type="checkbox"
                        disabled={locked}
                        checked={
                            changed[id] ?? chapters.some(({ recipes }) => recipes.some(({ id }) => id === props.recipe))
                        }
                        onChange={event => void put(id, event.target.checked)}
                        style={{ width: 22, height: 22, flex: 'none', margin: 0, accentColor: look.accent }}
                    />
                    <span style={{ overflowWrap: 'anywhere' }}>{title}</span>
                </label>
            ))}
            <TitleForm
                label={t('newCollection')}
                action={t('create')}
                locked={locked}
                onSubmit={create}
            />
            {error ? <Notice error>{error}</Notice> : null}
        </div>
    );
}

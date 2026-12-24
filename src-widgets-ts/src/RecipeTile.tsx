import type React from 'react';

import { useKitchen } from './Kitchen';
import type { Recipe } from './lib/data';
import { duration } from './lib/format';
import { RecipePicture } from './RecipePicture';

/** Style of a grid of tiles: one column below 480 px, more when there is room. */
export const tileGrid: React.CSSProperties = {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 230px), 1fr))',
    gap: 12,
    alignContent: 'start',
};

/** Props of RecipeTile. */
interface RecipeTileProps {
    /** The recipe. */
    recipe: Recipe;
    /** One row with a small picture on the left. */
    compact?: boolean;
    /** Called on a tap. */
    onOpen: (recipe: Recipe) => void;
}

/**
 * A recipe with picture, title, time and rating.
 *
 * @param props Recipe and handler
 * @param props.recipe The recipe
 * @param props.compact One row with a small picture on the left
 * @param props.onOpen Called on a tap
 * @returns The tile
 */
export function RecipeTile(props: RecipeTileProps): React.JSX.Element {
    const { look, language } = useKitchen();
    const { recipe, compact } = props;
    const rating =
        recipe.rating === null
            ? ''
            : `★ ${recipe.rating.toLocaleString(language, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}`;
    const facts = [duration(recipe.totalTime), rating].filter(Boolean).join(' · ');
    return (
        <button
            type="button"
            onClick={() => props.onOpen(recipe)}
            style={{
                // A button centres its content when the grid stretches it; a column starts at the top.
                display: 'flex',
                flexDirection: compact ? 'row' : 'column',
                alignItems: compact ? 'center' : 'stretch',
                justifyContent: 'flex-start',
                width: '100%',
                padding: 0,
                overflow: 'hidden',
                border: 0,
                borderRadius: compact ? 8 : 14,
                background: look.surface,
                color: look.text,
                font: 'inherit',
                textAlign: 'left',
                cursor: 'pointer',
            }}
        >
            <div style={{ flex: 'none', width: compact ? 64 : '100%' }}>
                <RecipePicture
                    id={recipe.id}
                    image={recipe.image}
                />
            </div>
            <div style={{ minWidth: 0, padding: compact ? '0 12px' : '8px 12px 12px' }}>
                <div
                    lang={language}
                    style={{
                        fontWeight: 600,
                        ...(compact
                            ? { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }
                            : { overflowWrap: 'anywhere', hyphens: 'auto' }),
                    }}
                >
                    {recipe.title}
                </div>
                {facts ? (
                    <div style={{ marginTop: compact ? 0 : 4, fontSize: 14, color: look.muted }}>{facts}</div>
                ) : null}
            </div>
        </button>
    );
}

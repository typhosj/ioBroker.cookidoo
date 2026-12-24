import type React from 'react';
import { useEffect, useState } from 'react';

import { useKitchen } from './Kitchen';

/**
 * A hue for a recipe, always the same one, so a page of replacement pictures is not one grey area.
 *
 * @param id Recipe ID
 * @returns 0 to 359
 */
export function hueOf(id: string): number {
    let hash = 0;
    for (const char of id) {
        hash = (hash * 31 + char.charCodeAt(0)) % 360;
    }
    // Neighbouring IDs differ in the last digit only; the factor moves them far apart.
    return (hash * 137) % 360;
}

/**
 * The picture of a recipe. Our own drawing shows while it loads, when there is none and when it fails; after a
 * reconnect of the page a failed picture is tried once more.
 *
 * @param props Recipe
 * @param props.id Recipe ID, for the colour of the drawing
 * @param props.image Address of the picture
 * @returns The picture, as wide as its place, 4:3 unless that takes too much of the screen
 */
export function RecipePicture(props: { id: string; image: string | null }): React.JSX.Element {
    const { look, epoch } = useKitchen();
    const [state, setState] = useState<'loading' | 'shown' | 'failed'>('loading');
    useEffect(() => setState(previous => (previous === 'shown' ? previous : 'loading')), [epoch]);
    useEffect(() => setState('loading'), [props.image]);
    const hue = hueOf(props.id);
    const [back, line] = look.dark
        ? [`hsl(${hue}, 25%, 22%)`, `hsl(${hue}, 35%, 62%)`]
        : [`hsl(${hue}, 45%, 90%)`, `hsl(${hue}, 35%, 45%)`];
    return (
        <div
            style={{
                position: 'relative',
                width: '100%',
                aspectRatio: '4 / 3',
                maxHeight: '35vh',
                flex: 'none',
                overflow: 'hidden',
                background: back,
            }}
        >
            {state === 'shown' ? null : (
                <svg
                    data-replacement=""
                    viewBox="0 0 120 90"
                    width="100%"
                    height="100%"
                    fill="none"
                    stroke={line}
                    strokeWidth="3"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                >
                    <path d="M48 37c-4-5 4-8 0-14M60 37c-4-5 4-8 0-14M72 37c-4-5 4-8 0-14" />
                    <path
                        d="M34 45h52c0 14-9 25-26 25S34 59 34 45z"
                        fill={line}
                        fillOpacity="0.25"
                    />
                    <path d="M50 75h20" />
                </svg>
            )}
            {props.image && state !== 'failed' ? (
                <img
                    src={props.image}
                    alt=""
                    loading="lazy"
                    referrerPolicy="no-referrer"
                    onLoad={() => setState('shown')}
                    onError={() => setState('failed')}
                    style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover' }}
                />
            ) : null}
        </div>
    );
}

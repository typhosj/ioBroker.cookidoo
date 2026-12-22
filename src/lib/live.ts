import { str, type Timers } from './util';

type CookStatus = 'running' | 'paused' | 'done' | 'acknowledged' | 'stale';

export type LiveValues = Record<
    | 'status'
    | 'active'
    | 'recipe'
    | 'recipeId'
    | 'step'
    | 'stepNumber'
    | 'stepTotal'
    | 'finishAt'
    | 'temperature'
    | 'targetTemperature'
    | 'message'
    | 'messageTitle'
    | 'messageCriticality',
    string | number | boolean | null
>;

/** One decoded push of an appliance. */
interface CookState {
    /** Appliance ID, see `applianceId`. */
    id: string;
    /** Whole ID in lower case, to notice two appliances with the same object ID. Never logged. */
    deviceId: string;
    /** Lower-cased `state` of the push. */
    status: CookStatus;
    /** Values of all live states. */
    values: LiveValues;
    /** When the state turns stale, epoch ms, or null. */
    staleAt: number | null;
    /** When the state is cleared, epoch ms, or null. */
    dismissAt: number | null;
}

/** Values after the dismissal date: idle, everything else empty. */
export const CLEARED: LiveValues = {
    status: 'idle',
    active: false,
    recipe: null,
    recipeId: null,
    step: null,
    stepNumber: null,
    stepTotal: null,
    finishAt: null,
    temperature: null,
    targetTemperature: null,
    message: null,
    messageTitle: null,
    messageCriticality: null,
};

const STATUS: Record<string, CookStatus> = {
    RUNNING: 'running',
    PAUSED: 'paused',
    DONE: 'done',
    ACKNOWLEDGED: 'acknowledged',
};

/** Longest delay a Node timer accepts. */
const MAX_DELAY = 2 ** 31 - 1;

/**
 * A remote-monitoring ID without surrounding space, in lower case; empty for anything but text.
 *
 * @param deviceId untrusted `deviceId`
 */
export function normalDeviceId(deviceId: unknown): string {
    return typeof deviceId === 'string' ? deviceId.trim().toLowerCase() : '';
}

/**
 * Object ID of an appliance: the first 12 characters of its remote-monitoring ID, lower-case hex.
 *
 * @param deviceId untrusted `deviceId`
 */
export function applianceId(deviceId: unknown): string | undefined {
    const id = normalDeviceId(deviceId).slice(0, 12);
    return /^[a-f0-9]{12}$/.test(id) ? id : undefined;
}

/**
 * Temperature in °C from "98°C", "212°F", "100", a number; null for "---", "" and anything else.
 *
 * @param v untrusted display value
 */
export function parseTemperature(v: unknown): number | null {
    if (typeof v === 'number') {
        return Number.isFinite(v) ? v : null;
    }
    const m = typeof v === 'string' ? /^\s*(-?\d+(?:[.,]\d+)?)\s*°?\s*([CF])?\s*$/i.exec(v) : null;
    if (!m) {
        return null;
    }
    const value = Number(m[1].replace(',', '.'));
    if (!Number.isFinite(value)) {
        return null;
    }
    return m[2]?.toUpperCase() === 'F' ? Math.round((((value - 32) * 5) / 9) * 10) / 10 : value;
}

/** Largest time a Date can hold, in epoch ms. */
const MAX_TIME = 8.64e15;

/**
 * Epoch milliseconds from ISO text or epoch seconds/milliseconds (number or digits).
 *
 * @param v untrusted timestamp
 */
export function parseTimestamp(v: unknown): number | null {
    let ms = Number.NaN;
    if (typeof v === 'number') {
        ms = v > 1e12 ? v : v * 1000;
    } else if (typeof v === 'string') {
        const text = v.trim();
        if (/^\d+$/.test(text)) {
            return parseTimestamp(Number(text));
        }
        // Date.parse alone also reads text such as "step 5" as a date.
        if (/^\d{4}-\d{2}-\d{2}T/.test(text)) {
            ms = Date.parse(text);
        }
    }
    return ms > 0 && ms <= MAX_TIME ? ms : null;
}

/**
 * "5/9" into text, number and total.
 *
 * @param v untrusted step text
 */
export function parseStep(v: unknown): { step: string | null; stepNumber: number | null; stepTotal: number | null } {
    const step = str(v, 20);
    const m = step ? /^(\d{1,3})\s*\/\s*(\d{1,3})$/.exec(step) : null;
    return { step, stepNumber: m ? Number(m[1]) : null, stepTotal: m ? Number(m[2]) : null };
}

/**
 * The cook state of a decoded push payload; undefined without a usable appliance ID or state.
 *
 * @param p flat payload (see `decodePush`)
 */
export function decodeCookState(p: Record<string, unknown>): CookState | undefined {
    const first = (...keys: string[]): unknown => keys.map(k => p[k]).find(v => v !== undefined && v !== null);
    const id = applianceId(p.deviceId);
    const raw = first('state');
    const status = typeof raw === 'string' ? STATUS[raw.trim().toUpperCase()] : undefined;
    if (!id || !status) {
        return undefined;
    }
    return {
        id,
        deviceId: normalDeviceId(p.deviceId),
        status,
        values: {
            status,
            active: status === 'running' || status === 'paused',
            recipe: str(first('leadingText', 'leadingInfoText', 'infoText')),
            recipeId: str(first('recipeId'), 100),
            ...parseStep(first('trailingText', 'trailingInfoText')),
            finishAt:
                parseTimestamp(first('completedDate', 'completedTimestamp')) ?? parseTimestamp(first('endTimestamp')),
            temperature: parseTemperature(first('primaryInfo')),
            targetTemperature: parseTemperature(first('secondaryInfo')),
            message: str(first('messageBody')),
            messageTitle: str(first('messageTitle')),
            messageCriticality: str(first('messageCriticality'), 50),
        },
        staleAt: parseTimestamp(first('staleDate', 'staleTimestamp')),
        dismissAt: parseTimestamp(first('dismissalDate')),
    };
}

/**
 * Values for an appliance whose stored status is from an earlier run. The timers of that run are gone,
 * so running or paused would stay forever, as would done or acknowledged; undefined when nothing has to change.
 *
 * @param status stored `status` value
 */
export function restartValues(status: unknown): Partial<LiveValues> | undefined {
    if (status === 'done' || status === 'acknowledged') {
        return CLEARED;
    }
    return status === 'running' || status === 'paused' ? { status: 'stale', active: false } : undefined;
}

/** Applies cook states and runs the stale and dismissal timers per appliance. */
export class LiveTracker {
    private readonly pending = new Map<string, unknown[]>();
    private stopped = false;

    /**
     * @param timers managed timers
     * @param now current time, epoch ms
     * @param write receives the changed values of an appliance
     */
    public constructor(
        private readonly timers: Timers,
        private readonly now: () => number,
        private readonly write: (id: string, values: Partial<LiveValues>) => void,
    ) {}

    /**
     * Writes the state and re-arms both timers of its appliance; does nothing after `stop`.
     *
     * @param state decoded cook state
     */
    public apply(state: CookState): void {
        if (this.stopped) {
            return;
        }
        this.cancel(state.id);
        this.write(state.id, state.values);
        const handles: unknown[] = [];
        // Known limit: a date more than 24.8 days ahead arms no timer; the next push re-arms.
        const arm = (at: number | null, values: Partial<LiveValues>): void => {
            const delay = at === null ? -1 : Math.max(0, at - this.now());
            if (at !== null && delay <= MAX_DELAY) {
                const handle = this.timers.set(() => {
                    handles.splice(handles.indexOf(handle), 1);
                    this.write(state.id, values);
                }, delay);
                handles.push(handle);
            }
        };
        // A stale timer due at or after the dismissal would turn an idle appliance stale again.
        if (state.dismissAt === null || (state.staleAt !== null && state.staleAt < state.dismissAt)) {
            arm(state.staleAt, { status: 'stale', active: false });
        }
        arm(state.dismissAt, CLEARED);
        this.pending.set(state.id, handles);
    }

    /** Cancels all timers for good. */
    public stop(): void {
        this.stopped = true;
        for (const id of [...this.pending.keys()]) {
            this.cancel(id);
        }
    }

    private cancel(id: string): void {
        for (const handle of this.pending.get(id) ?? []) {
            this.timers.clear(handle);
        }
        this.pending.delete(id);
    }
}

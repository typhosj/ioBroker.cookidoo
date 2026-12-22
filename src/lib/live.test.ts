import { expect } from 'chai';
import { FakeClock } from '../../test/fakes';
import {
    CLEARED,
    LiveTracker,
    applianceId,
    decodeCookState,
    parseStep,
    parseTemperature,
    parseTimestamp,
    restartValues,
    type LiveValues,
} from './live';

const DEVICE = '22e920b2d6184cec6c854cd005d6aa8fb851d7e783478b50f361ac8d1ab97bfe';

describe('live', () => {
    it('derives appliance IDs', () => {
        expect(applianceId(DEVICE)).to.equal('22e920b2d618');
        expect(applianceId(DEVICE.toUpperCase())).to.equal('22e920b2d618');
        expect(applianceId('22e920b2d61')).to.equal(undefined);
        expect(applianceId('zze920b2d6184cec')).to.equal(undefined);
        expect(applianceId(42)).to.equal(undefined);
    });

    it('parses temperatures', () => {
        expect(parseTemperature('100°C')).to.equal(100);
        expect(parseTemperature('98,5 °C')).to.equal(98.5);
        expect(parseTemperature('212°F')).to.equal(100);
        expect(parseTemperature('100')).to.equal(100);
        expect(parseTemperature(37)).to.equal(37);
        expect(parseTemperature('9'.repeat(400))).to.equal(null);
        for (const none of ['---', '–', '', 'abc', null, undefined, Number.NaN]) {
            expect(parseTemperature(none), String(none)).to.equal(null);
        }
    });

    it('parses timestamps', () => {
        expect(parseTimestamp('2026-12-21T18:42:00Z')).to.equal(Date.parse('2026-12-21T18:42:00Z'));
        expect(parseTimestamp(1_766_300_000_000)).to.equal(1_766_300_000_000);
        expect(parseTimestamp(1_766_300_000)).to.equal(1_766_300_000_000);
        expect(parseTimestamp('1766300000')).to.equal(1_766_300_000_000);
        expect(parseTimestamp('')).to.equal(null);
        expect(parseTimestamp('soon')).to.equal(null);
    });

    it('rejects timestamps that are not ISO text or epoch values', () => {
        for (const none of ['-1', 'n/a 1', 'step 5', '0001-01-01T00:00:00Z', '0', 0, -1, Number.NaN, null, {}]) {
            expect(parseTimestamp(none), JSON.stringify(none)).to.equal(null);
        }
    });

    it('rejects timestamps beyond the largest valid date', () => {
        expect(parseTimestamp(8.64e15)).to.equal(8.64e15);
        expect(parseTimestamp('8640000000000000')).to.equal(8.64e15);
        expect(parseTimestamp(8.64e15 + 1)).to.equal(null);
        expect(parseTimestamp('8640000000000001')).to.equal(null);
        expect(parseTimestamp(1e300)).to.equal(null);
    });

    it('parses steps', () => {
        expect(parseStep('5/9')).to.deep.equal({ step: '5/9', stepNumber: 5, stepTotal: 9 });
        expect(parseStep('5')).to.deep.equal({ step: '5', stepNumber: null, stepTotal: null });
        expect(parseStep('')).to.deep.equal({ step: null, stepNumber: null, stepTotal: null });
        for (const step of ['5/', '/9', '1000/2']) {
            expect(parseStep(step)).to.deep.equal({ step, stepNumber: null, stepTotal: null });
        }
    });

    it('decodes a push payload', () => {
        const state = decodeCookState({
            deviceId: DEVICE,
            state: 'running',
            leadingText: 'Risotto',
            trailingText: '5/9',
            completedDate: '2026-12-21T18:42:00Z',
            primaryInfo: '---',
            secondaryInfo: '100°C',
            staleDate: '2026-12-21T19:42:00Z',
            dismissalDate: '2026-12-21T21:42:00Z',
        });
        expect(state?.id).to.equal('22e920b2d618');
        expect(state?.values).to.deep.include({
            status: 'running',
            active: true,
            recipe: 'Risotto',
            stepNumber: 5,
            finishAt: Date.parse('2026-12-21T18:42:00Z'),
            temperature: null,
            targetTemperature: 100,
        });
        expect(state?.staleAt).to.equal(Date.parse('2026-12-21T19:42:00Z'));
        expect(decodeCookState({ deviceId: DEVICE })).to.equal(undefined);
        expect(decodeCookState({ deviceId: DEVICE, state: 'BOILING' })).to.equal(undefined);
        expect(decodeCookState({ state: 'RUNNING' })).to.equal(undefined);
    });

    it('does not apply a state that is unknown, STALE or not text', () => {
        for (const state of ['STALE', 'stale', 1, {}, ['RUNNING'], true, null]) {
            expect(decodeCookState({ deviceId: DEVICE, state }), JSON.stringify(state)).to.equal(undefined);
        }
    });

    it('turns text fields of the wrong type into null', () => {
        const state = decodeCookState({
            deviceId: DEVICE,
            state: 'RUNNING',
            leadingText: 5,
            recipeId: {},
            trailingText: ['5/9'],
            messageBody: true,
            messageTitle: 7,
            messageCriticality: {},
        });
        expect(state?.values).to.deep.include({
            recipe: null,
            recipeId: null,
            step: null,
            stepNumber: null,
            stepTotal: null,
            message: null,
            messageTitle: null,
            messageCriticality: null,
        });
    });

    it('reads the message fields and the recipe ID', () => {
        const state = decodeCookState({
            deviceId: DEVICE,
            state: 'DONE',
            recipeId: 'r123456',
            messageBody: 'Guten Appetit',
            messageTitle: 'Fertig',
            messageCriticality: 'INFO',
        });
        expect(state?.values).to.deep.include({
            recipeId: 'r123456',
            message: 'Guten Appetit',
            messageTitle: 'Fertig',
            messageCriticality: 'INFO',
        });
    });

    it('reads the fallback keys', () => {
        const at = 1_766_300_000_000;
        const decode = (fields: Record<string, unknown>): ReturnType<typeof decodeCookState> =>
            decodeCookState({ deviceId: DEVICE, state: 'RUNNING', ...fields });
        const state = decode({
            leadingInfoText: 'Brot',
            trailingInfoText: '2/4',
            completedTimestamp: at,
            staleTimestamp: at + 1,
        });
        expect(state?.values).to.deep.include({ recipe: 'Brot', stepNumber: 2, finishAt: at });
        expect(state?.staleAt).to.equal(at + 1);
        expect(decode({ infoText: 'Suppe' })?.values.recipe).to.equal('Suppe');
        expect(decode({ endTimestamp: at })?.values.finishAt).to.equal(at);
        expect(decode({ completedDate: 'soon', endTimestamp: at })?.values.finishAt).to.equal(at);
    });

    describe('tracker', () => {
        let clock: FakeClock;
        let writes: [string, Partial<LiveValues>][];
        let tracker: LiveTracker;
        const push = (fields: Record<string, unknown>): void => {
            const state = decodeCookState({ deviceId: DEVICE, ...fields });
            if (!state) {
                throw new Error('not decodable');
            }
            tracker.apply(state);
        };
        beforeEach(() => {
            clock = new FakeClock();
            writes = [];
            tracker = new LiveTracker(
                clock,
                () => clock.now,
                (id, values) => writes.push([id, values]),
            );
        });
        const iso = (offsetMs: number): string => new Date(clock.now + offsetMs).toISOString();

        it('follows start, pause, done and acknowledged', () => {
            for (const s of ['RUNNING', 'PAUSED', 'DONE', 'ACKNOWLEDGED']) {
                push({ state: s });
            }
            expect(writes.map(([, v]) => [v.status, v.active])).to.deep.equal([
                ['running', true],
                ['paused', true],
                ['done', false],
                ['acknowledged', false],
            ]);
        });

        it('turns stale, then idle, and a new push resets both timers', () => {
            push({ state: 'RUNNING', staleDate: iso(60_000), dismissalDate: iso(120_000) });
            clock.advance(59_999);
            expect(writes).to.have.length(1);
            push({ state: 'RUNNING', staleDate: iso(60_000), dismissalDate: iso(120_000) });
            clock.advance(59_999);
            expect(writes).to.have.length(2);
            clock.advance(1);
            expect(writes.at(-1)).to.deep.equal(['22e920b2d618', { status: 'stale', active: false }]);
            clock.advance(60_000);
            expect(writes.at(-1)).to.deep.equal(['22e920b2d618', CLEARED]);
            expect(clock.count).to.equal(0);
        });

        it('fires past dates at once and never arms a timer beyond the timer range', () => {
            push({ state: 'DONE', staleDate: iso(-1000), dismissalDate: iso(40 * 86_400_000) });
            clock.advance(0);
            expect(writes.at(-1)?.[1]).to.deep.equal({ status: 'stale', active: false });
            expect(clock.count).to.equal(0);
        });

        // [staleDate, dismissalDate] as offsets from now in ms; undefined = date missing
        for (const [name, stale, dismiss, expected] of [
            ['dismissal before stale', 120_000, 60_000, ['done', 'idle']],
            ['equal dates', 60_000, 60_000, ['done', 'idle']],
            ['stale 1 ms before dismissal', 59_999, 60_000, ['done', 'stale', 'idle']],
            ['both past, stale first', -2000, -1000, ['done', 'stale', 'idle']],
            ['both past, dismissal first', -1000, -2000, ['done', 'idle']],
            ['both past and equal', -1000, -1000, ['done', 'idle']],
            ['only a stale date', 60_000, undefined, ['done', 'stale']],
            ['only a dismissal date', undefined, 60_000, ['done', 'idle']],
            ['no date', undefined, undefined, ['done']],
        ] as const) {
            it(`orders the timers: ${name}`, () => {
                push({
                    state: 'DONE',
                    staleDate: stale === undefined ? undefined : iso(stale),
                    dismissalDate: dismiss === undefined ? undefined : iso(dismiss),
                });
                clock.advance(200_000);
                expect(writes.map(([, v]) => v.status)).to.deep.equal(expected);
                expect(clock.count).to.equal(0);
            });
        }

        it('arms a delay of exactly 2^31-1 ms and none 1 ms above', () => {
            const max = 2 ** 31 - 1;
            push({ state: 'RUNNING', dismissalDate: iso(max + 1) });
            expect(clock.count).to.equal(0);
            push({ state: 'RUNNING', dismissalDate: iso(max) });
            expect(clock.count).to.equal(1);
            push({ state: 'RUNNING', staleDate: 8.64e15 - 1, dismissalDate: 8.64e15 });
            expect(clock.count).to.equal(0);
        });

        it('keeps the state on a dismissal date that is no date', () => {
            for (const dismissalDate of ['-1', 'n/a 1', 'step 5']) {
                push({ state: 'RUNNING', dismissalDate });
                clock.advance(0);
                expect(writes.at(-1)?.[1].status, dismissalDate).to.equal('running');
                expect(clock.count).to.equal(0);
            }
        });

        it('keeps the timers of each appliance apart and stop clears all', () => {
            const other = { deviceId: 'aaaaaaaaaaaa', state: 'RUNNING' };
            push({ ...other, staleDate: iso(60_000), dismissalDate: iso(120_000) });
            push({ state: 'RUNNING', staleDate: iso(90_000) });
            push({ state: 'PAUSED', staleDate: iso(90_000) });
            expect(clock.count).to.equal(3);
            clock.advance(60_000);
            expect(writes.at(-1)).to.deep.equal(['aaaaaaaaaaaa', { status: 'stale', active: false }]);
            tracker.stop();
            expect(clock.count).to.equal(0);
        });

        it('ignores a state applied after stop', () => {
            tracker.stop();
            push({ state: 'RUNNING', staleDate: iso(60_000), dismissalDate: iso(120_000) });
            expect(writes).to.have.length(0);
            expect(clock.count).to.equal(0);
        });

        it('stop cancels every timer', () => {
            push({ state: 'RUNNING', staleDate: iso(60_000), dismissalDate: iso(120_000) });
            tracker.stop();
            expect(clock.count).to.equal(0);
            clock.advance(200_000);
            expect(writes).to.have.length(1);
        });
    });

    it('ends a cooking state stored by an earlier run', () => {
        for (const status of ['running', 'paused']) {
            expect(restartValues(status), status).to.deep.equal({ status: 'stale', active: false });
        }
        for (const status of ['done', 'acknowledged']) {
            expect(restartValues(status), status).to.deep.equal(CLEARED);
        }
        for (const status of ['idle', 'stale', '', 'RUNNING', null, undefined, 1]) {
            expect(restartValues(status), String(status)).to.equal(undefined);
        }
    });
});

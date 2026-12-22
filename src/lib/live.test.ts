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

    it('parses steps', () => {
        expect(parseStep('5/9')).to.deep.equal({ step: '5/9', stepNumber: 5, stepTotal: 9 });
        expect(parseStep('5')).to.deep.equal({ step: '5', stepNumber: null, stepTotal: null });
        expect(parseStep('')).to.deep.equal({ step: null, stepNumber: null, stepTotal: null });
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
            expect(writes.at(-1)).to.deep.equal(['22e920b2d618', { status: 'stale' }]);
            clock.advance(60_000);
            expect(writes.at(-1)).to.deep.equal(['22e920b2d618', CLEARED]);
            expect(clock.count).to.equal(0);
        });

        it('fires past dates at once and never arms a timer beyond the timer range', () => {
            push({ state: 'DONE', staleDate: iso(-1000), dismissalDate: iso(40 * 86_400_000) });
            clock.advance(0);
            expect(writes.at(-1)?.[1]).to.deep.equal({ status: 'stale' });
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
            push({ state: 'RUNNING', staleDate: '9'.repeat(400), dismissalDate: 1e300 });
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
});

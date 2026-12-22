import { expect } from 'chai';
import { fixture } from '../../test/fakes';
import { RingBuffer, buildDiagnostics, sanitizePush, structureOf } from './diagnostics';

describe('diagnostics', () => {
    it('reduces lists to their structure', () => {
        expect(structureOf({ a: 'x', b: [{ c: 1 }, { c: 2 }], d: null, e: true })).to.deep.equal({
            a: 'string',
            b: [{ c: 'number' }],
            d: 'null',
            e: 'boolean',
        });
        expect(structureOf([])).to.deep.equal([]);
        expect(structureOf(undefined)).to.equal('undefined');
    });

    it('removes secrets from pushes and cuts device IDs', () => {
        const clean = sanitizePush({
            data: {
                deviceId: '22e920b2d6184cec6c854cd005d6aa8fb851d7e783478b50f361ac8d1ab97bfe',
                token: 'T',
                userEmail: 'a@b.c',
                remoteMonitoringInfo:
                    '{"deviceId":"22e920b2d6184cec6c854cd005d6aa8fb851d7e783478b50f361ac8d1ab97bfe","authorId":"u-1","state":"DONE"}',
            },
        });
        expect(clean).to.deep.equal({
            data: { deviceId: '22e920b2d618', remoteMonitoringInfo: { deviceId: '22e920b2d618', state: 'DONE' } },
        });
    });

    it('keeps the last entries only', () => {
        const ring = new RingBuffer<number>(2);
        [1, 2, 3].forEach(n => ring.push(n));
        expect(ring.values()).to.deep.equal([2, 3]);
        ring.values().push(9);
        expect(ring.values()).to.deep.equal([2, 3]);
    });

    it('never contains personal data of the fixtures', () => {
        const text = buildDiagnostics({
            version: '0.0.1',
            models: ['TM7'],
            subscriptionLevel: 'PREMIUM',
            pushes: [fixture('push-flat.json'), fixture('push-string.json')],
            lists: {
                shoppingList: fixture('shopping.json'),
                week: fixture('week.json'),
                recipes: fixture('own-recipes.json'),
                custom: fixture('custom-collections.json'),
                managed: fixture('managed-collections.json'),
                subscriptions: fixture('subscriptions.json'),
            },
        });
        for (const secret of [
            '4a74c102-3ee6-4bcd-9227-2c403900b8de',
            '2d336b56-6c23-49bb-9543-5bdf0344eedf',
            'Test Cook',
            'Milch',
            'Vongole',
            'f361ac8d1ab97bfe',
        ]) {
            expect(text, secret).to.not.include(secret);
        }
        expect(JSON.parse(text)).to.include({ version: '0.0.1', subscriptionLevel: 'PREMIUM' });
    });

    const JWT = `eyJhbGciOiJIUzI1NiJ9.${'aB3_'.repeat(20)}`;
    const FCM = `cX9:APA91b${'Zx-7'.repeat(30)}`;
    const AUTHOR = '4a74c102-3ee6-4bcd-9227-2c403900b8de';

    it('removes personal data in unexpected places', () => {
        const text = buildDiagnostics({
            version: '0.0.1',
            models: ['TM7', 'dave@example.com'],
            subscriptionLevel: JWT,
            pushes: [
                {
                    data: {
                        leadingText: `Hallo anna.muster@example.com, ${JWT}`,
                        recipeId: FCM,
                        trailingText: 'Bearer abc123',
                        messageTitle: 'https://x.test/cb?access_token=short1&x=1',
                        primaryInfo: '[{"authorId":"u-17"}]',
                        secondaryInfo: '{"authorId":"u-18","broken',
                        messageBody: JSON.stringify(JSON.stringify({ password: 'hunter2' })),
                        deviceId: 'bob@example.com',
                        'eve@example.com': 1,
                        [AUTHOR]: { x: AUTHOR },
                        mail: 'x',
                        ['__proto__']: 'mallory@example.com',
                    },
                },
                'carol%40example.com',
                [[FCM]],
            ],
            lists: {
                week: { [AUTHOR]: 1, 'eve@example.com': { [FCM]: 'x' }, 'Test Cook': 1, r214846: 1, 'rmi:x-y': 1 },
            },
        });
        for (const secret of [
            'example.com',
            'eyJ',
            'APA91',
            'abc123',
            'short1',
            'u-17',
            'u-18',
            'hunter2',
            'bob@',
            '4a74c102',
            'Test Cook',
            'r214846',
        ]) {
            expect(text, secret).to.not.include(secret);
        }
        expect(text).to.include('Hallo ').and.include('rmi:x-y');
    });

    it('removes labelled secrets, long numbers and phone numbers', () => {
        const bad: [unknown, string[]][] = [
            [{ name: 'access_token', value: 'short1' }, ['short1']],
            [{ key: 'access token', a: 1, b: 2, value: 'short1' }, ['short1']],
            [{ id: ['token', 'abc123'] }, ['abc123']],
            [['x', ['PIN', 4711]], ['4711']],
            [
                { androidId: 5, android_id: 'aid', phoneNumber: 'pn', pwd: 'p1', userPin: 4711, PIN: 4712, otp: 'o1' },
                ['aid', 'pn', 'p1', '4711', '4712', 'o1'],
            ],
            [{ x: 4611686018427387000, y: 491701234567, z: -491701234567 }, ['46116', '4917']],
            ['4611686018427387904', ['46116']],
            ['id4611686018427387904', ['46116']],
            ['Tel. +49 170 1234567', ['1234567']],
            ['0170 1234567', ['1234567']],
            ['030/1234567', ['1234567']],
            ['{"password":"my secret pw","broken', ['secret', 'pw']],
            ['["token", "abc123"', ['abc123']],
            ['note: {"password":"my secret pw","broken', ['secret', 'pw"']],
            ['Cookie: a=b; sid=xyz', ['a=b', 'xyz']],
            ['Authorization: AidLogin 123:456', ['123', '456']],
            ['AidLogin 123:456', ['123', '456']],
            ['userPin=4711 otp: 4712', ['4711', '4712']],
        ];
        for (const [value, secrets] of bad) {
            const out = JSON.stringify(sanitizePush({ data: value }));
            for (const secret of secrets) {
                expect(out, JSON.stringify(value)).to.not.include(secret);
            }
        }
        expect(sanitizePush('Cookie: a=b; sid=xyz\nSchritt 2')).to.contain('Schritt 2');
    });

    it('keeps a normal cooking push unchanged', () => {
        const data = {
            deviceId: '22e920b2d618',
            state: 'RUNNING',
            step: 5,
            stepTotal: 9,
            shopping: true,
            pinned: false,
            PINNED: 1,
            hotplate: 'on',
            topping: 'Spinach, pineapple',
            leadingText: 'Risotto alla milanese',
            trailingText: '5/9',
            primaryInfo: '98°C',
            temperature: 98.6,
            weight: 1500,
            completedDate: '2026-12-21T18:42:00Z',
            staleDate: '2026-12-21T19:42:00.000000000+01:00',
            finishAt: 1766342520,
            dismissAt: 1766342520000,
            seconds: '1766342520',
            millis: '1766342520000',
            day: 20261221,
            printed: '01-02-2026 18:30',
            recipeId: 'r123456',
            cookingActivityId: 'a1b2c3',
            messageTitle: 'Fertig',
            messageBody: 'Guten Appetit! {1} "Pinienkerne" streuen.',
        };
        expect(sanitizePush({ data })).to.deep.equal({ data });
    });

    it('keeps recipe names, long words and dates readable', () => {
        const data = {
            leadingText: 'Erdbeer-Rhabarber-Streuselkuchen-Auflauf',
            staleDate: '2026-12-21T19:42:00.000000+01:00',
            primaryInfo: '98°C',
        };
        expect(sanitizePush({ data })).to.deep.equal({ data });
    });

    it('accepts any value and limits depth and size', () => {
        for (const value of [null, undefined, true, 5, '', '{', '{broken', []]) {
            expect(sanitizePush(value)).to.deep.equal(value);
        }
        let deep: unknown = 'leaf';
        for (let i = 0; i < 5000; i++) {
            deep = { a: deep };
        }
        const letters = [...'abcdefghijkl'];
        const names = letters.flatMap(x => letters.flatMap(y => letters.map(z => x + y + z)));
        const wide = Object.fromEntries(names.map(name => [name, 'some text']));
        const text = buildDiagnostics({
            version: '0.0.1',
            models: Array.from({ length: 1000 }, () => 'M'.repeat(1000)),
            subscriptionLevel: null,
            pushes: [...Array.from({ length: 30 }, () => wide), deep],
            lists: { deep, wide: [wide] },
        });
        expect(text).to.not.include('leaf');
        expect(text.length).to.be.below(50_000);
        const parsed = JSON.parse(text) as { pushes: unknown[]; lists: Record<string, unknown> };
        expect(parsed.pushes).to.have.length(20);
        expect(parsed.lists.wide).to.equal('(too large)');
    });

    it('gets through a long text', function () {
        // No measurement: a pattern with quadratic backtracking needs minutes here, a linear one milliseconds.
        this.timeout(30_000);
        for (const text of ['a'.repeat(200_000), 'token'.repeat(40_000)]) {
            expect(sanitizePush(text)).to.equal('(removed)');
        }
    });
});

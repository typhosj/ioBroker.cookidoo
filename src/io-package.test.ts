import { strict as assert } from 'node:assert';
import { common, encryptedNative, native, protectedNative } from '../io-package.json';

describe('io-package.json', () => {
    it('keeps the password encrypted and protected', () => {
        assert.deepEqual(encryptedNative, ['password']);
        assert.deepEqual(protectedNative, ['password']);
    });

    it('declares the native defaults', () => {
        assert.deepEqual(Object.keys(native).sort(), [
            'calendar',
            'collections',
            'email',
            'live',
            'locale',
            'password',
            'pollMinutes',
            'recipes',
            'shoppingList',
            'weeksAhead',
        ]);
        assert.equal(native.password, '');
    });

    it('accepts sendTo messages', () => {
        assert.equal(common.messagebox, true);
    });
});

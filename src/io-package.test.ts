import { strict as assert } from 'node:assert';
import { common, encryptedNative, native, protectedNative } from '../io-package.json';

describe('io-package.json', () => {
    it('keeps the password encrypted, and the email address protected as well', () => {
        assert.deepEqual(encryptedNative, ['password']);
        assert.deepEqual(protectedNative, ['email', 'password']);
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
            'staples',
            'weeksAhead',
        ]);
        assert.equal(native.password, '');
    });

    it('accepts sendTo messages', () => {
        assert.equal(common.supportedMessages.custom, true);
        // Replaced by supportedMessages.
        assert.equal('messagebox' in common, false);
    });
});

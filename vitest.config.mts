import { defineConfig } from 'vitest/config';

export default defineConfig({
    test: {
        environment: 'jsdom',
        include: ['src-widgets-ts/src/**/*.test.{ts,tsx}'],
        setupFiles: ['src-widgets-ts/src/test/setup.ts'],
    },
});

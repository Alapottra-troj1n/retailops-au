import { defineConfig } from 'vitest/config';
import tsconfigPaths from 'vite-tsconfig-paths';

export default defineConfig({
    plugins: [tsconfigPaths()],
    test: {
        environment: 'node',
        include: ['lib/**/*.test.ts', 'lib/**/__tests__/**/*.test.ts'],
        // Pin the process timezone so timezone-sensitive assertions are reproducible
        // on any developer machine or CI runner. Several functions under test are
        // specifically guarding against server-local-time leakage, so the process
        // timezone must NOT match the business timezone used in the fixtures.
        env: {
            TZ: 'UTC',
        },
    },
});

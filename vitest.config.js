import { defineConfig } from 'vitest/config';
// production, because Better Auth only limits sign-in attempts there, and it is what we ship
export default defineConfig({ test: { env: { NODE_ENV: 'production' }, include: ['tests/unit/**/*.test.js', 'tests/integration/**/*.test.js'], testTimeout: 30000, hookTimeout: 30000, fileParallelism: false } });

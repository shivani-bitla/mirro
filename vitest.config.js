import { defineConfig } from 'vitest/config';
export default defineConfig({ test: { include: ['tests/unit/**/*.test.js', 'tests/integration/**/*.test.js'], testTimeout: 30000, hookTimeout: 30000, fileParallelism: false } });

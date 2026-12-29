import { defineConfig } from 'vitest/config';
import { resolve } from 'node:path';

export default defineConfig({
  resolve: {
    alias: {
      '@featherwa/shared': resolve(__dirname, 'packages/shared/src/index.ts'),
      '@featherwa/storage': resolve(__dirname, 'packages/storage/src/index.ts'),
      '@featherwa/core': resolve(__dirname, 'packages/core/src/index.ts'),
      '@featherwa/api': resolve(__dirname, 'packages/api/src/index.ts'),
      '@featherwa/sdk': resolve(__dirname, 'packages/sdk/src/index.ts'),
      '@featherwa/mcp': resolve(__dirname, 'packages/mcp/src/index.ts'),
    },
  },
  test: {
    globals: false,
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    testTimeout: 15000,
    pool: 'forks',
  },
});

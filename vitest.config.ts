import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: false,
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      reporter: ['text'],
      // Just below current coverage. Raise these as tests are added.
      thresholds: { statements: 91, branches: 87, functions: 95, lines: 92 },
    },
  },
});

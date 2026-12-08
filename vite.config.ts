import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Relative asset paths so the build can be loaded by a desktop/mobile wrapper later.
  base: './',
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
  },
});

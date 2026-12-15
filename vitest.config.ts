import { defineConfig } from 'vitest/config';

// Unit tests for the protocol and config parsing. The embed's browser
// behaviour (AT-14, AT-15) is covered end to end in apps/embed-fixture.
export default defineConfig({
  test: {
    environment: 'jsdom',
    include: ['test/**/*.test.ts'],
  },
});

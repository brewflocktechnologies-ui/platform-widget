import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// Unit tests for the protocol and config parsing. The embed's browser
// behaviour (AT-14, AT-15) is covered end to end in apps/embed-fixture.
export default defineConfig({
  // No test opens a real realtime connection: `centrifuge` is a stub here (and need not be installed to run them).
  resolve: { alias: { centrifuge: fileURLToPath(new URL('test/stubs/centrifuge.ts', import.meta.url)) } },
  test: {
    environment: 'jsdom',
    include: ['test/**/*.test.ts'],
    // `vitest run --coverage` writes coverage/lcov.info for SonarQube (sonar-project.local.properties).
    coverage: { provider: 'v8', include: ['src/**'], reporter: ['lcov', 'text-summary'] },
  },
});

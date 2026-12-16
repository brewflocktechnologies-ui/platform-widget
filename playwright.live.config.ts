import { defineConfig } from '@playwright/test';

// Live end-to-end spec against the running local stack (see e2e/live.spec.ts): no web server of its own.
export default defineConfig({
  testDir: 'e2e',
  testMatch: 'live.spec.ts',
  timeout: 90_000,
  workers: 1,
  reporter: [['list']],
  use: { browserName: 'chromium', trace: 'retain-on-failure' },
});

import { defineConfig, devices } from '@playwright/test';

// The specs that write nothing to the platform, in the three engines: no web server of its own.
// The live end-to-end spec has its own config (playwright.live.config.ts).
export default defineConfig({
  testDir: 'e2e',
  testIgnore: 'live.spec.ts',
  workers: 1,
  reporter: [['list']],
  use: { trace: 'retain-on-failure' },
  projects: [
    { name: 'chromium', use: devices['Desktop Chrome'] },
    { name: 'firefox', use: devices['Desktop Firefox'] },
    { name: 'webkit', use: devices['Desktop Safari'] },
  ],
});

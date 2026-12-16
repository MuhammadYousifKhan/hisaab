import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: './tests/e2e', workers: 1, timeout: 60000,
  // The dev server compiles each page the first time it is opened, which can take well over the default 5 seconds.
  expect: { timeout: 30000 },
  use: { baseURL: 'http://localhost:3017', channel: 'msedge', viewport: { width: 1440, height: 1000 }, trace: 'retain-on-failure' },
  webServer: { command: 'npm run dev -- --port 3017', url: 'http://localhost:3017', reuseExistingServer: !process.env.CI, env: { PGLITE_DIR: 'memory://', DATABASE_URL: '' } },
});

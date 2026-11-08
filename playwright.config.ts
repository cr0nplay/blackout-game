import { defineConfig, devices } from '@playwright/test';

// Start both servers explicitly: pnpm dev; pnpm build && pnpm preview.
// Browser checks attach to them; this config never terminates the user's preview.
export default defineConfig({
  testDir: './tests/browser',
  timeout: 60_000,
  expect: { timeout: 5000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list'], ['html', { outputFolder: 'artifacts/browser-report', open: 'never' }]],
  outputDir: 'artifacts/browser-results',
  // Software rendering keeps these checks usable while a native game uses the GPU.
  use: { ...devices['Desktop Chrome'], launchOptions:{args:['--disable-gpu']}, baseURL: 'http://127.0.0.1:5173', trace: 'off', screenshot: 'only-on-failure' },
  projects: [
    { name: 'chromium', testIgnore: '**/production.spec.ts' },
    { name: 'production', testMatch: '**/production.spec.ts', use: { baseURL: 'http://127.0.0.1:4173' } },
  ],
});

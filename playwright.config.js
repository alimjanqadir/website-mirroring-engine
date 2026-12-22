import { defineConfig } from '@playwright/test';
import { CONTEXT_OPTIONS } from './test/e2e/acceptance/harness/context.js';

export default defineConfig({
  testDir: './test/e2e/acceptance',
  testMatch: '**/*.e2e.test.js',
  outputDir: '.tmp-tests/e2e-artifacts',
  timeout: 15 * 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [
    ['list'],
    ['html', { outputFolder: '.tmp-tests/e2e-report', open: 'never' }],
  ],
  projects: [
    { name: 'full', use: { preset: 'full' } },
    { name: 'minimal', use: { preset: 'minimal' } },
  ],
  use: {
    headless: true,
    // Full Chromium (new headless) rather than headless shell, for WebGPU support.
    channel: 'chromium',
    ...CONTEXT_OPTIONS,
    launchOptions: {
      args: [
        '--enable-unsafe-webgpu',
        '--enable-unsafe-swiftshader',
        '--ignore-gpu-blocklist',
      ],
    },
  },
});

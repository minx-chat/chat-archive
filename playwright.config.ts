import { defineConfig, devices } from '@playwright/test'

const origin = 'http://127.0.0.1:4177'

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 45_000,
  workers: 2,
  use: { baseURL: origin, trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 1000 } } },
    { name: 'mobile', use: { ...devices['Pixel 7'], defaultBrowserType: 'chromium' } },
  ],
  webServer: {
    command: 'npm run build && npm run preview -- --host 127.0.0.1 --port 4177 --strictPort',
    url: origin,
    reuseExistingServer: false,
    timeout: 120_000,
  },
})

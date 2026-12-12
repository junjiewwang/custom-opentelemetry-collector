import { defineConfig } from '@playwright/test';

/**
 * 与 scripts/verify/compose.yaml 配套的前端回归测试。
 * 运行前：docker compose -f scripts/verify/compose.yaml up -d --wait
 * 运行：  npm run test:e2e
 */
export default defineConfig({
  testDir: './tests',
  fullyParallel: false,
  workers: 1,
  reporter: 'list',
  timeout: 30_000,
  use: {
    baseURL: process.env.VERIFY_BASE_URL || 'http://127.0.0.1:18088',
    channel: 'chrome',
    headless: true,
  },
});

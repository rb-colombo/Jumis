import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { defineConfig, devices } from '@playwright/test';

function resolveLocalChromiumFallback(): string | undefined {
  if (process.env.PLAYWRIGHT_EXECUTABLE_PATH) {
    return process.env.PLAYWRIGHT_EXECUTABLE_PATH;
  }
  if (process.env.CI) {
    return undefined;
  }
  const cacheRoot = path.join(os.homedir(), '.cache', 'ms-playwright');
  if (!fs.existsSync(cacheRoot)) return undefined;

  const entries = fs
    .readdirSync(cacheRoot)
    .filter((d) => d.startsWith('chromium-'))
    .sort()
    .reverse();

  for (const dir of entries) {
    const candidate = path.join(cacheRoot, dir, 'chrome-linux64', 'chrome');
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

function isHomeConfigWritable(): boolean {
  try {
    const configDir = path.join(os.homedir(), '.config');
    const target = fs.existsSync(configDir) ? configDir : os.homedir();
    fs.accessSync(target, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

const fallbackExecutable = resolveLocalChromiumFallback();
const sandboxLaunchEnv = isHomeConfigWritable()
  ? undefined
  : {
      ...(process.env as Record<string, string>),
      HOME: os.tmpdir(),
      XDG_CONFIG_HOME: os.tmpdir(),
      XDG_CACHE_HOME: os.tmpdir(),
    };

export default defineConfig({
  testDir: './tests',
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: 'http://127.0.0.1:4321',
    trace: 'on-first-retry',
    launchOptions: {
      ...(fallbackExecutable ? { executablePath: fallbackExecutable } : {}),
      ...(sandboxLaunchEnv ? { env: sandboxLaunchEnv } : {}),
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-crash-reporter',
        '--no-crashpad',
      ],
    },
  },
  projects: [
    {
      name: 'chromium-desktop',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
      },
    },
  ],
  webServer: {
    command: 'npx astro preview --host 127.0.0.1 --port 4321',
    url: 'http://127.0.0.1:4321/',
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
});

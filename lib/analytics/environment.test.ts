import assert from 'node:assert/strict';
import test from 'node:test';
import {
  analyticsEnvironment,
  posthogHost,
  posthogHonorsPrivacySignals,
  posthogProjectToken,
  privacySignalBlocksPosthog,
  resetRuntimeAnalyticsEnvironmentForTests,
  shouldEnablePosthog,
} from './environment';

const KEYS = [
  'NEXT_PUBLIC_POSTHOG_KEY',
  'NEXT_PUBLIC_POSTHOG_HOST',
  'NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN',
  'NEXT_PUBLIC_POSTHOG_ACTIVATION',
  'NEXT_PUBLIC_POSTHOG_PRIVACY_SIGNALS',
  'VERCEL_ENV',
  'NEXT_PUBLIC_VERCEL_ENV',
] as const;

function snapshotEnv(): Record<(typeof KEYS)[number], string | undefined> {
  return {
    NEXT_PUBLIC_POSTHOG_KEY: process.env.NEXT_PUBLIC_POSTHOG_KEY,
    NEXT_PUBLIC_POSTHOG_HOST: process.env.NEXT_PUBLIC_POSTHOG_HOST,
    NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN: process.env.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN,
    NEXT_PUBLIC_POSTHOG_ACTIVATION: process.env.NEXT_PUBLIC_POSTHOG_ACTIVATION,
    NEXT_PUBLIC_POSTHOG_PRIVACY_SIGNALS: process.env.NEXT_PUBLIC_POSTHOG_PRIVACY_SIGNALS,
    VERCEL_ENV: process.env.VERCEL_ENV,
    NEXT_PUBLIC_VERCEL_ENV: process.env.NEXT_PUBLIC_VERCEL_ENV,
  };
}

function restoreEnv(saved: Record<(typeof KEYS)[number], string | undefined>): void {
  for (const key of KEYS) {
    const value = saved[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

test('production key plus host enable PostHog without an activation latch', () => {
  const saved = snapshotEnv();
  resetRuntimeAnalyticsEnvironmentForTests();
  try {
    delete process.env.NEXT_PUBLIC_POSTHOG_ACTIVATION;
    delete process.env.NEXT_PUBLIC_POSTHOG_PRIVACY_SIGNALS;
    delete process.env.NEXT_PUBLIC_VERCEL_ENV;
    delete process.env.NEXT_PUBLIC_POSTHOG_HOST;
    assert.equal(posthogHost(), '');

    process.env.NEXT_PUBLIC_POSTHOG_KEY = 'phc_test';
    process.env.VERCEL_ENV = 'development';
    assert.equal(analyticsEnvironment(), 'development');
    assert.equal(shouldEnablePosthog(), false);

    process.env.VERCEL_ENV = 'preview';
    assert.equal(shouldEnablePosthog(), false);

    process.env.VERCEL_ENV = 'production';
    assert.equal(shouldEnablePosthog(), false);

    process.env.NEXT_PUBLIC_POSTHOG_HOST = 'https://us.i.posthog.com';
    delete process.env.NEXT_PUBLIC_POSTHOG_KEY;
    process.env.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN = 'phc_legacy';
    assert.equal(posthogProjectToken(), '');
    assert.equal(shouldEnablePosthog(), false);

    process.env.NEXT_PUBLIC_POSTHOG_KEY = 'phc_test';
    assert.equal(shouldEnablePosthog(), true);
    for (const activation of [' enabled', 'enabled ', 'ENABLED', '1', '']) {
      process.env.NEXT_PUBLIC_POSTHOG_ACTIVATION = activation;
      assert.equal(shouldEnablePosthog(), true, JSON.stringify(activation));
    }
  } finally {
    restoreEnv(saved);
    resetRuntimeAnalyticsEnvironmentForTests();
  }
});

test('GPC and DNT turn analytics off by default', () => {
  const saved = snapshotEnv();
  const previousNavigator = globalThis.navigator;
  const previousWindow = globalThis.window;
  resetRuntimeAnalyticsEnvironmentForTests();
  try {
    delete process.env.NEXT_PUBLIC_POSTHOG_PRIVACY_SIGNALS;
    delete process.env.NEXT_PUBLIC_POSTHOG_ACTIVATION;
    delete process.env.NEXT_PUBLIC_VERCEL_ENV;
    process.env.NEXT_PUBLIC_POSTHOG_KEY = 'phc_test';
    process.env.NEXT_PUBLIC_POSTHOG_HOST = 'https://us.i.posthog.com';
    process.env.VERCEL_ENV = 'production';
    assert.equal(posthogHonorsPrivacySignals(), true);
    assert.equal(privacySignalBlocksPosthog({ gpc: true, dnt: null }), true);
    assert.equal(privacySignalBlocksPosthog({ gpc: false, dnt: '1' }), true);
    assert.equal(privacySignalBlocksPosthog({ gpc: false, dnt: 'yes' }), true);
    assert.equal(privacySignalBlocksPosthog({ gpc: false, dnt: '0' }), false);
    assert.equal(privacySignalBlocksPosthog({ gpc: false, dnt: null }), false);
    process.env.NEXT_PUBLIC_POSTHOG_PRIVACY_SIGNALS = 'honor ';
    assert.equal(posthogHonorsPrivacySignals(), true);
    assert.equal(privacySignalBlocksPosthog({ gpc: true, dnt: null }), true);

    setBrowser('https://www.lendertrusthub.com/', false);
    (globalThis.navigator as Navigator & { globalPrivacyControl?: boolean }).globalPrivacyControl = true;
    assert.equal(shouldEnablePosthog(), false);
    setBrowser('https://www.lendertrusthub.com/', false);
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { webdriver: false, doNotTrack: '1', cookieEnabled: true },
    });
    assert.equal(shouldEnablePosthog(), false);
    setBrowser('https://www.lendertrusthub.com/', false);
    assert.equal(shouldEnablePosthog(), true);
  } finally {
    restoreBrowser(previousWindow, previousNavigator);
    restoreEnv(saved);
    resetRuntimeAnalyticsEnvironmentForTests();
  }
});

test('localhost and webdriver stay off even in production', () => {
  const saved = snapshotEnv();
  const previousNavigator = globalThis.navigator;
  const previousWindow = globalThis.window;
  resetRuntimeAnalyticsEnvironmentForTests();
  try {
    delete process.env.NEXT_PUBLIC_POSTHOG_ACTIVATION;
    delete process.env.NEXT_PUBLIC_POSTHOG_PRIVACY_SIGNALS;
    process.env.NEXT_PUBLIC_POSTHOG_KEY = 'phc_test';
    process.env.NEXT_PUBLIC_POSTHOG_HOST = 'https://us.i.posthog.com';
    process.env.VERCEL_ENV = 'production';
    delete process.env.NEXT_PUBLIC_VERCEL_ENV;

    setBrowser('https://www.lendertrusthub.com/', false);
    assert.equal(shouldEnablePosthog(), true);

    setBrowser('http://localhost:3000/', false);
    assert.equal(shouldEnablePosthog(), false);
    setBrowser('http://127.0.0.1:3000/', false);
    assert.equal(shouldEnablePosthog(), false);
    setBrowser('http://lender.local/', false);
    assert.equal(shouldEnablePosthog(), false);

    setBrowser('https://www.lendertrusthub.com/', true);
    assert.equal(shouldEnablePosthog(), false);
  } finally {
    restoreBrowser(previousWindow, previousNavigator);
    restoreEnv(saved);
    resetRuntimeAnalyticsEnvironmentForTests();
  }
});

function setBrowser(href: string, webdriver: boolean): void {
  const url = new URL(href);
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { location: { hostname: url.hostname, href, pathname: url.pathname } },
  });
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { webdriver, doNotTrack: null, cookieEnabled: true },
  });
}

function restoreBrowser(previousWindow: Window | undefined, previousNavigator: Navigator | undefined): void {
  if (previousWindow === undefined) delete (globalThis as { window?: Window }).window;
  else Object.defineProperty(globalThis, 'window', { configurable: true, value: previousWindow });
  if (previousNavigator === undefined) delete (globalThis as { navigator?: Navigator }).navigator;
  else Object.defineProperty(globalThis, 'navigator', { configurable: true, value: previousNavigator });
}

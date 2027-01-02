import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  analyticsDistinctId,
  isReplayEvent,
  maskReplayDomAttribute,
  REPLAY_MASK_TEXT_SELECTOR,
  REPLAY_PRIVATE_DATA_ATTRIBUTES,
  sanitizeAnalyticsPathname,
  sanitizeAnalyticsRequestBody,
  sanitizeAnalyticsUrl,
  sanitizeCaptureResult,
  sanitizeCapturedNetworkRequest,
  sanitizeHeatmapData,
  stripHeatmapUrlKey,
  stripElementsChainText,
  suppressExceptionCapture,
} from './privacy';
import {
  analyticsEnvironment,
  isPosthogAdminPath,
  isPosthogAuthPath,
  resetRuntimeAnalyticsEnvironmentForTests,
  setRuntimeAnalyticsEnvironment,
  shouldEnablePosthog,
} from './environment';
import { POSTHOG_INIT_CONFIG } from './posthog-browser';
import { TRUSTHUB_HUB } from './trusthub-events';
import { pageviewDedupeKey, syncPosthogIdentity } from './trusthub';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ASK = 'what is a reasonable origination fee';

const FILTERED_LENDERS_PATH =
  '/local-lenders?q=mortgage&zip=33301&loanType=fha&creditTier=fair&loan=300000&page=2&utm_source=newsletter&utm_medium=email&utm_campaign=jan&utm_term=x&gclid=abc#rates';
const FILTERED_LENDERS_URL = `https://www.lendertrusthub.com${FILTERED_LENDERS_PATH}`;
const ALLOWED_CAMPAIGN_QUERY = 'utm_source=newsletter&utm_medium=email&utm_campaign=jan';
const ALLOWED_CAMPAIGN_URL = `https://www.lendertrusthub.com/local-lenders?${ALLOWED_CAMPAIGN_QUERY}`;
const STRIPPED_QUERY_MARKERS = [
  'q=mortgage',
  'zip=33301',
  'loanType=fha',
  'creditTier=fair',
  'loan=300000',
  'page=2',
  'utm_term=x',
  'gclid=abc',
  '#rates',
  'state=FL',
  'state=MA',
];

function assertOnlyAllowedCampaignQuery(value: unknown, label: string): void {
  const text = String(value ?? '');
  assert.equal(text.includes(ALLOWED_CAMPAIGN_QUERY) || text.includes('utm_source=newsletter'), true, label);
  assert.match(text, /utm_source=newsletter/, label);
  assert.match(text, /utm_medium=email/, label);
  assert.match(text, /utm_campaign=jan/, label);
  for (const marker of STRIPPED_QUERY_MARKERS) {
    assert.equal(text.includes(marker), false, `${label} still has ${marker}`);
  }
}

function assertPathnameHasNoQuery(value: unknown, expected: string, label: string): void {
  const text = String(value ?? '');
  assert.equal(text, expected, label);
  assert.equal(text.includes('?'), false, `${label} still has a query`);
  assert.equal(text.includes('#'), false, `${label} still has a hash`);
}

test('URL sanitizer strips q and other free-text query params', () => {
  const current = sanitizeAnalyticsUrl(
    'https://www.lendertrusthub.com/ask?q=who+lends+in+miami&state=FL&page=2&email=a%40b.c&token=secret',
  );
  assert.equal(current?.includes('q='), false);
  assert.equal(current?.includes('email='), false);
  assert.equal(current?.includes('token='), false);
  assert.equal(current?.includes('state=FL'), false);
  assert.equal(current?.includes('page=2'), false);
  assert.equal(current, 'https://www.lendertrusthub.com/ask');
  assert.equal(sanitizeAnalyticsPathname('/ask?q=secret%20question&state=MA'), '/ask');
  assert.equal(sanitizeAnalyticsPathname('/lenders/freedom-mortgage'), '/lenders/freedom-mortgage');
});

test('before_send sanitizes URL properties and keeps the PostHog token', () => {
  const event = sanitizeCaptureResult({
    event: '$pageview',
    properties: {
      token: 'phc_public',
      distinct_id: '11111111-1111-4111-8111-111111111111',
      q: 'raw search text',
      query: 'also raw',
      $current_url: 'https://www.lendertrusthub.com/ask?q=licensed%20lenders&state=FL',
      $referrer: 'https://example.com/?q=secret',
      $pathname: '/ask?q=secret&state=FL',
      $title: 'Ask: licensed lenders',
    },
  });
  assert.equal(event?.properties?.token, 'phc_public');
  assert.equal(event?.properties?.distinct_id, '11111111-1111-4111-8111-111111111111');
  assert.equal(event?.properties?.q, undefined);
  assert.equal(event?.properties?.query, undefined);
  assert.equal(event?.properties?.$current_url, 'https://www.lendertrusthub.com/ask');
  assert.equal(event?.properties?.$pathname, '/ask');
  assert.equal(event?.properties?.$title, 'Lender Trust Hub');
});

test('autocapture never carries element text or the raw Ask query', () => {
  const event = sanitizeCaptureResult({
    event: '$autocapture',
    properties: {
      token: 'phc_test_token',
      $current_url: `https://www.lendertrusthub.com/ask?q=${encodeURIComponent(ASK)}&state=FL`,
      $pathname: '/ask',
      $el_text: ASK,
      $elements_chain: `button.chip:text="${ASK}"nth-child="1"`,
      $elements: [{ tag_name: 'button', $el_text: ASK, text: ASK, 'attr__aria-label': ASK }],
    },
  });
  assert.equal(event?.properties?.$el_text, undefined);
  assert.equal(/origination fee/i.test(JSON.stringify(event)), false);
});

test('elements chain text stripping handles escaped quotes', () => {
  assert.equal(
    stripElementsChainText('a.x:attr__href="/d"text="a \\"b\\" c"nth-child="2";label:text="s"'),
    'a.x:attr__href="/d"nth-child="2";label:',
  );
});

test('custom search events carry no raw search text', () => {
  const event = sanitizeCaptureResult({
    event: 'search_results_returned',
    properties: { token: 'phc_test_token', hub: 'lender', surface: 'ask', result_count: 12, q: ASK, query: ASK, search: ASK },
  });
  assert.equal(/origination fee/i.test(JSON.stringify(event)), false);
  assert.equal(event?.properties?.result_count, 12);
});

test('q-only navigations get a new pageview dedupe key', () => {
  const a = 'https://www.lendertrusthub.com/ask?q=first+question&state=FL';
  const b = 'https://www.lendertrusthub.com/ask?q=second+question&state=FL';
  assert.equal(sanitizeAnalyticsUrl(a), sanitizeAnalyticsUrl(b));
  assert.notEqual(pageviewDedupeKey('/ask', a), pageviewDedupeKey('/ask', b));
  assert.equal(pageviewDedupeKey('/ask', a), pageviewDedupeKey('/ask', `${a}#results`));
});

test('session recording stays on and replay text selector masks everything', () => {
  assert.equal(isReplayEvent('$snapshot'), true);
  assert.equal(isReplayEvent('$pageview'), false);
  assert.equal(POSTHOG_INIT_CONFIG.disable_session_recording, false);
  assert.equal(POSTHOG_INIT_CONFIG.autocapture, true);
  assert.equal(POSTHOG_INIT_CONFIG.capture_pageview, false);
  assert.equal(POSTHOG_INIT_CONFIG.capture_pageleave, true);
  assert.equal(POSTHOG_INIT_CONFIG.person_profiles, 'identified_only');
  assert.equal(POSTHOG_INIT_CONFIG.save_campaign_params, false);
  assert.deepEqual(POSTHOG_INIT_CONFIG.custom_campaign_params, []);
  assert.equal(POSTHOG_INIT_CONFIG.disable_surveys, true);
  assert.equal(POSTHOG_INIT_CONFIG.session_recording.maskAllInputs, true);
  assert.equal(POSTHOG_INIT_CONFIG.session_recording.maskInputOptions.password, true);
  assert.equal(POSTHOG_INIT_CONFIG.session_recording.maskInputOptions.email, true);
  assert.equal(POSTHOG_INIT_CONFIG.session_recording.maskInputOptions.text, true);
  assert.equal(POSTHOG_INIT_CONFIG.session_recording.maskInputOptions.tel, true);
  assert.equal(POSTHOG_INIT_CONFIG.session_recording.maskInputOptions.search, true);
  assert.equal(POSTHOG_INIT_CONFIG.session_recording.maskInputOptions.number, true);
  assert.equal(POSTHOG_INIT_CONFIG.session_recording.maskInputOptions.url, true);
  assert.equal(POSTHOG_INIT_CONFIG.session_recording.maskInputOptions.textarea, true);
  assert.equal(POSTHOG_INIT_CONFIG.session_recording.maskTextSelector, '*');
  assert.equal(typeof POSTHOG_INIT_CONFIG.session_recording.maskTextFn, 'function');
  assert.equal(typeof POSTHOG_INIT_CONFIG.session_recording.maskInputFn, 'function');
  assert.equal(typeof POSTHOG_INIT_CONFIG.session_recording.maskAttributeFn, 'function');
  assert.equal(typeof POSTHOG_INIT_CONFIG.session_recording.maskCapturedNetworkRequestFn, 'function');
  assert.equal(POSTHOG_INIT_CONFIG.session_recording.maskTextFn('85000'), '*****');
  assert.equal(POSTHOG_INIT_CONFIG.session_recording.maskInputFn('zt9k3@replay.test'), '*'.repeat('zt9k3@replay.test'.length));
  const maskedNow = POSTHOG_INIT_CONFIG.session_recording.maskAttributeFn('aria-valuenow', '37.4');
  assert.equal(maskedNow.includes('37.4'), false);
  const maskedStyle = POSTHOG_INIT_CONFIG.session_recording.maskAttributeFn('style', 'width: 62.333%; background-color: rgb(20, 184, 166);');
  assert.equal(maskedStyle.includes('62.333'), false);
  assert.match(maskedStyle, /width:\s*0%/);
  assert.equal(
    POSTHOG_INIT_CONFIG.session_recording.maskAttributeFn('aria-label', 'Debt-to-income result'),
    'Debt-to-income result',
  );
  assert.equal(REPLAY_MASK_TEXT_SELECTOR, '*');
  const source = readFileSync(path.join(HERE, 'posthog-browser.ts'), 'utf8');
  assert.match(source, /save_campaign_params:\s*false/);
  assert.match(source, /custom_campaign_params:\s*\[\s*\]/);
  assert.match(source, /disable_session_recording:\s*false/);
  assert.match(source, /maskTextSelector:\s*'\*'/);
  assert.match(source, /maskTextFn:/);
  assert.match(source, /maskAttributeFn:/);
  assert.match(source, /maskCapturedNetworkRequestFn:/);
  assert.match(source, /installAnalyticsTransportGuard/);
  assert.match(source, /sanitizeCaptureResult/);
  assert.match(source, /isPosthogExcludedPath/);
  assert.match(source, /input\[type="password"\]/);
  assert.equal(POSTHOG_INIT_CONFIG.capture_heatmaps, false);
  assert.equal(POSTHOG_INIT_CONFIG.enable_heatmaps, false);
  assert.match(source, /capture_heatmaps:\s*false/);
  assert.match(source, /enable_heatmaps:\s*false/);
  assert.doesNotMatch(source, /capture_heatmaps\s*:\s*true/);
  assert.doesNotMatch(source, /enable_heatmaps\s*:\s*true/);
});

test('recorder strips url queries and private data attributes before compression', () => {
  const mask = POSTHOG_INIT_CONFIG.session_recording.maskAttributeFn;
  const marker = 'zebraquokkaplum';
  assert.equal(
    mask('href', `https://www.lendertrusthub.com/ask?q=${marker}#results`),
    'https://www.lendertrusthub.com/ask',
  );
  assert.equal(mask('href', `/ask?q=${marker}`), '/ask');
  assert.equal(mask('href', `//cdn.example/app.js?v=1#x`), '//cdn.example/app.js');
  assert.equal(mask('href', '#states'), '');
  assert.equal(mask('src', 'https://cdn.example/a.png?token=abc'), 'https://cdn.example/a.png');
  assert.equal(mask('action', `/ask?q=${marker}`), '/ask');
  assert.equal(mask('formaction', 'https://www.lendertrusthub.com/ask?email=a@b.test'), 'https://www.lendertrusthub.com/ask');
  assert.equal(mask('xlink:href', `/icons.svg?q=${marker}#a`), '/icons.svg');
  assert.equal(
    mask('srcset', `/a.png?q=${marker} 1x, https://cdn.example/b.png?v=2 2x`),
    '/a.png 1x, https://cdn.example/b.png 2x',
  );
  assert.equal(mask('href', 'mailto:person@example.test').includes('example.test'), false);
  assert.match(mask('href', 'javascript:alert(1)'), /^\*+$/);
  assert.match(mask('href', 'http://['), /^\*+$/);
  assert.equal(mask('href', 'https://user:pass@www.lendertrusthub.com/ask?q=secret'), 'https://www.lendertrusthub.com/ask');
  for (const name of REPLAY_PRIVATE_DATA_ATTRIBUTES) {
    const masked = maskReplayDomAttribute(name, marker);
    assert.equal(masked.includes(marker), false, name);
    assert.match(masked, /^\*+$/);
  }
  const saved = {
    closest(selector: string) {
      return selector === '[data-saved-lender]' ? saved : null;
    },
  };
  assert.equal(
    maskReplayDomAttribute('href', 'https://www.lendertrusthub.com/lenders/quokkalender?from=/my-lending', saved),
    'https://www.lendertrusthub.com/lenders/[masked]',
  );
  assert.equal(maskReplayDomAttribute('href', '/lenders/quokkalender', saved), '/lenders/[masked]');
  assert.equal(
    mask('href', `https://www.lendertrusthub.com/lenders/quokkalender?q=${marker}`),
    'https://www.lendertrusthub.com/lenders/quokkalender',
  );
  assert.equal(maskReplayDomAttribute('href', '/local-lenders/florida', saved), '/local-lenders/florida');
});

test('heatmaps stay off and a queried current url is stripped before send', () => {
  const source = readFileSync(path.join(HERE, 'posthog-browser.ts'), 'utf8');
  assert.match(source, /capture_heatmaps:\s*false/);
  assert.match(source, /enable_heatmaps:\s*false/);
  assert.doesNotMatch(source, /capture_heatmaps\s*:\s*true/);
  assert.doesNotMatch(source, /enable_heatmaps\s*:\s*true/);
  const marker = 'zebraquokkaplum';
  const autocapture = sanitizeCaptureResult({
    event: '$autocapture',
    properties: {
      distinct_id: '11111111-1111-4111-8111-111111111111',
      $current_url: `https://www.lendertrusthub.com/ask?q=${marker}&state=FL`,
    },
  });
  const current = String(autocapture?.properties?.$current_url || '');
  assert.equal(current.includes(marker), false);
  assert.equal(current.includes('q='), false);
  assert.match(current, /\/ask/);
  const heatmap = sanitizeCaptureResult({
    event: '$heatmap',
    properties: {
      distinct_id: '11111111-1111-4111-8111-111111111111',
      $current_url: `https://www.lendertrusthub.com/?code=${marker}&email=${marker}@example.test#states`,
    },
  });
  const body = JSON.stringify(heatmap);
  assert.equal(body.includes(marker), false);
  assert.equal(body.includes('code='), false);
  assert.equal(body.includes('email='), false);
});

test('heatmap data keys drop query strings and hashes before send', () => {
  const marker = 'zebraquokkaplum';
  const event = sanitizeCaptureResult({
    event: '$$heatmap',
    properties: {
      distinct_id: '11111111-1111-4111-8111-111111111111',
      $current_url: `https://www.lendertrusthub.com/ask?q=${marker}&code=${marker}&email=${marker}@example.test#results`,
      $heatmap_data: {
        [`https://www.lendertrusthub.com/ask?q=${marker}&state=FL#results`]: [{ x: 12, y: 40, type: 'click' }],
        [`https://www.lendertrusthub.com/?code=${marker}&email=${marker}@example.test#states`]: [{ x: 8, y: 16, type: 'click' }],
        [`/ask?q=${marker}#top`]: [{ x: 1, y: 2, type: 'mousemove' }],
      },
    },
  });
  assert.ok(event);
  const data = event?.properties?.$heatmap_data as Record<string, unknown>;
  const keys = Object.keys(data);
  assert.deepEqual(keys.sort(), ['/ask', 'https://www.lendertrusthub.com/', 'https://www.lendertrusthub.com/ask'].sort());
  const body = JSON.stringify(event);
  assert.equal(body.includes(marker), false);
  assert.equal(body.includes('q='), false);
  assert.equal(body.includes('code='), false);
  assert.equal(body.includes('email='), false);
  assert.equal(body.includes('#results'), false);
  assert.equal(body.includes('#states'), false);
  assert.equal(stripHeatmapUrlKey(`https://www.lendertrusthub.com/ask?q=${marker}#x`), 'https://www.lendertrusthub.com/ask');

  const dropped = sanitizeCaptureResult({
    event: '$$heatmap',
    properties: {
      distinct_id: '11111111-1111-4111-8111-111111111111',
      $heatmap_data: 'not-an-object',
    },
  });
  assert.equal(dropped, null);

  const properties: Record<string, unknown> = {
    $heatmap_data: {
      [`https://www.lendertrusthub.com/ask?q=${marker}`]: [{ x: 1, y: 1 }],
    },
  };
  sanitizeHeatmapData(properties);
  assert.deepEqual(Object.keys(properties.$heatmap_data as Record<string, unknown>), [
    'https://www.lendertrusthub.com/ask',
  ]);
});

test('uncompressed snapshots strip saved lender hrefs and searched names', () => {
  const marker = 'zebraquokkaplum';
  const event = sanitizeCaptureResult({
    event: '$snapshot',
    properties: {
      distinct_id: '11111111-1111-4111-8111-111111111111',
      $snapshot_data: {
        type: 2,
        data: {
          node: {
            type: 2,
            tagName: 'ul',
            attributes: { 'data-saved-lender': '' },
            childNodes: [
              {
                type: 2,
                tagName: 'a',
                attributes: {
                  href: `https://www.lendertrusthub.com/lenders/quokkalender?q=${marker}`,
                  'data-searched-name': marker,
                },
                childNodes: [{ type: 3, textContent: marker }],
              },
            ],
          },
        },
      },
    },
  });
  const body = JSON.stringify(event);
  assert.equal(body.includes(marker), false);
  assert.equal(body.includes('quokkalender'), false);
  assert.match(body, /\/lenders\/\[masked\]/);
});

test('replay events are kept and masked', () => {
  const planLabel = 'Austin purchase research';
  const estimate = 'LE · $420,000 loan at 6.25%';
  const event = sanitizeCaptureResult({
    event: '$snapshot',
    properties: {
      distinct_id: '11111111-1111-4111-8111-111111111111',
      $pathname: '/my-lending',
      $current_url: 'https://www.lendertrusthub.com/my-lending',
      $snapshot_data: {
        type: 2,
        data: {
          node: {
            type: 2,
            id: 1,
            tagName: 'div',
            attributes: { 'aria-label': `Plan ${planLabel}`, title: estimate },
            childNodes: [{ type: 3, id: 2, textContent: planLabel }, { type: 3, id: 3, textContent: estimate }],
          },
        },
      },
    },
  });
  const body = JSON.stringify(event);
  assert.equal(event?.event, '$snapshot');
  assert.equal(body.includes(planLabel), false);
  assert.equal(body.includes(estimate), false);
  assert.equal(body.includes('aria-label'), true);
});

test('exception properties can still be stripped by the sanitizer', () => {
  const dropped = suppressExceptionCapture({
    event: '$exception',
    properties: { $exception_message: ASK },
  });
  assert.equal(dropped, null);
  const pageview = suppressExceptionCapture({
    event: '$pageview',
    properties: { $pathname: '/privacy', $exception_list: [{ type: 'Error' }] },
  });
  assert.equal(pageview?.event, '$pageview');
  assert.equal(pageview?.properties && '$exception_list' in pageview.properties, false);
});

test('identify, pageview, and custom event payloads drop email, search, and auth fields', () => {
  const secret = 'who lends near my street address';
  const email = 'person@example.com';
  const identify = sanitizeCaptureResult({
    event: '$identify',
    properties: {
      distinct_id: email,
      email,
      password: 'hunter2-secret',
      access_token: 'auth-secret-value',
      otp: '998877',
      q: secret,
      search: secret,
      $ip: '203.0.113.10',
      $current_url: `https://www.lendertrusthub.com/ask?q=${encodeURIComponent(secret)}&code=ab&state=FL`,
      $set: { email, token: 'AuthZ9x7', search: secret },
    },
    $set: { email, password: 'hunter2-secret', search: secret },
  });
  const identifyJson = JSON.stringify(identify);
  assert.equal(identifyJson.includes(email), false);
  assert.equal(identifyJson.includes(secret), false);
  assert.equal(identifyJson.includes('hunter2-secret'), false);
  assert.equal(identifyJson.includes('auth-secret-value'), false);
  assert.equal(identifyJson.includes('998877'), false);
  assert.equal(identifyJson.includes('203.0.113.10'), false);
  assert.equal(identifyJson.includes('AuthZ9x7'), false);
  assert.equal(identify?.properties?.$geoip_disable, true);
  assert.equal(identify?.properties?.$ip, undefined);
  assert.equal(String(identify?.properties?.$current_url).includes('state=FL'), false);
  assert.equal(String(identify?.properties?.$current_url).includes('code='), false);
  assert.equal(String(identify?.properties?.$current_url).includes('q='), false);

  const pageview = sanitizeCaptureResult(
    suppressExceptionCapture({
      event: '$pageview',
      properties: {
        $current_url: `https://www.lendertrusthub.com/search?q=${encodeURIComponent(secret)}&email=${encodeURIComponent(email)}&state=FL`,
        $exception_message: secret,
        $exception_list: [{ type: 'Error', value: secret }],
      },
    }),
  );
  const pageJson = JSON.stringify(pageview);
  assert.equal(pageview?.event, '$pageview');
  assert.equal(pageJson.includes(secret), false);
  assert.equal(pageJson.includes(email), false);
  assert.equal(pageview?.properties?.$geoip_disable, true);

  const custom = sanitizeCaptureResult({
    event: 'search_submitted',
    properties: {
      surface: 'ask_form',
      success: true,
      stateCode: 'FL',
      query: secret,
      email,
      password: 'hunter2-secret',
    },
  });
  assert.equal(custom?.properties?.surface, 'ask_form');
  assert.equal(custom?.properties?.success, true);
  assert.equal(custom?.properties?.stateCode, 'FL');
  const customJson = JSON.stringify(custom);
  assert.equal(customJson.includes(secret), false);
  assert.equal(customJson.includes(email), false);
  assert.equal(customJson.includes('hunter2-secret'), false);
});

test('short authentication codes are stripped from the current url', () => {
  const cleaned = sanitizeAnalyticsUrl('https://www.lendertrusthub.com/auth/callback?code=ab&state=FL');
  assert.ok(cleaned);
  assert.equal(cleaned.includes('code='), false);
  assert.equal(cleaned.includes('state=FL'), false);
  assert.equal(cleaned, 'https://www.lendertrusthub.com/auth/callback');
});

test('production key plus host enable PostHog without an activation latch', () => {
  const saved = {
    key: process.env.NEXT_PUBLIC_POSTHOG_KEY,
    host: process.env.NEXT_PUBLIC_POSTHOG_HOST,
    activation: process.env.NEXT_PUBLIC_POSTHOG_ACTIVATION,
    vercel: process.env.VERCEL_ENV,
    next: process.env.NEXT_PUBLIC_VERCEL_ENV,
  };
  resetRuntimeAnalyticsEnvironmentForTests();
  const previousWindow = globalThis.window;
  try {
    delete process.env.NEXT_PUBLIC_POSTHOG_ACTIVATION;
    delete (globalThis as { window?: Window }).window;
    process.env.NEXT_PUBLIC_POSTHOG_KEY = 'phc_test';
    process.env.NEXT_PUBLIC_POSTHOG_HOST = 'https://collector.invalid';
    process.env.NEXT_PUBLIC_VERCEL_ENV = 'preview';
    delete process.env.VERCEL_ENV;
    assert.equal(shouldEnablePosthog(), false);
    process.env.NEXT_PUBLIC_VERCEL_ENV = 'production';
    delete process.env.NEXT_PUBLIC_POSTHOG_HOST;
    assert.equal(shouldEnablePosthog(), false);
    process.env.NEXT_PUBLIC_POSTHOG_HOST = 'https://collector.invalid';
    delete process.env.NEXT_PUBLIC_POSTHOG_KEY;
    assert.equal(shouldEnablePosthog(), false);
    process.env.NEXT_PUBLIC_POSTHOG_KEY = 'phc_test';
    process.env.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN = 'phc_legacy';
    assert.equal(shouldEnablePosthog(), true);
  } finally {
    delete process.env.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN;
    if (saved.key === undefined) delete process.env.NEXT_PUBLIC_POSTHOG_KEY;
    else process.env.NEXT_PUBLIC_POSTHOG_KEY = saved.key;
    if (saved.host === undefined) delete process.env.NEXT_PUBLIC_POSTHOG_HOST;
    else process.env.NEXT_PUBLIC_POSTHOG_HOST = saved.host;
    if (saved.activation === undefined) delete process.env.NEXT_PUBLIC_POSTHOG_ACTIVATION;
    else process.env.NEXT_PUBLIC_POSTHOG_ACTIVATION = saved.activation;
    if (saved.vercel === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = saved.vercel;
    if (saved.next === undefined) delete process.env.NEXT_PUBLIC_VERCEL_ENV;
    else process.env.NEXT_PUBLIC_VERCEL_ENV = saved.next;
    if (previousWindow === undefined) delete (globalThis as { window?: Window }).window;
    else Object.defineProperty(globalThis, 'window', { configurable: true, value: previousWindow });
    resetRuntimeAnalyticsEnvironmentForTests();
  }
});

test('hub super property is lender and identify uses an opaque id only', () => {
  assert.equal(TRUSTHUB_HUB, 'lender');
  const accountId = '11111111-1111-4111-8111-111111111111';
  const calls: string[] = [];
  let identified = false;
  const client = {
    identify(id: string, props?: Record<string, string>) {
      identified = true;
      calls.push(`identify:${id}:${JSON.stringify(props)}`);
    },
    reset() {
      identified = false;
      calls.push('reset');
    },
    _isIdentified() {
      return identified;
    },
  };
  assert.equal(syncPosthogIdentity(client, accountId), 'identified');
  assert.deepEqual(calls, [`identify:${accountId}:${JSON.stringify({ hub: 'lender' })}`]);
  assert.equal(syncPosthogIdentity(client, null), 'reset');
  assert.equal(syncPosthogIdentity(client, null), 'skipped');
  assert.equal(syncPosthogIdentity(client, 'person@example.com'), 'skipped');
  assert.equal(analyticsDistinctId('person@example.com'), null);
  assert.equal(analyticsDistinctId(accountId), accountId);
});

test('admin and auth callback paths are excluded and signed-out identity is null', () => {
  assert.equal(isPosthogAdminPath('/admin'), true);
  assert.equal(isPosthogAdminPath('/admin/login'), true);
  assert.equal(isPosthogAdminPath('/administrator'), false);
  assert.equal(isPosthogAuthPath('/auth/callback'), true);
  assert.equal(isPosthogAuthPath('/auth/confirm'), true);
  assert.equal(isPosthogAuthPath('/auth/network-handoff'), true);
  assert.equal(isPosthogAuthPath('/api/auth/magic-link'), true);
  assert.equal(isPosthogAuthPath('/api/specialist-identity/consume'), true);
  assert.equal(isPosthogAuthPath('/my-lending'), false);
  const source = readFileSync(path.join(HERE, '../../app/api/analytics/identity/route.ts'), 'utf8');
  assert.match(source, /Cache-Control': 'no-store'/);
  assert.match(source, /analyticsDistinctId/);
  assert.match(source, /createClient\(/);
  assert.match(source, /getUser\(/);
  assert.match(source, /distinctId: null/);
  const privacy = readFileSync(path.join(HERE, '../../app/privacy/page.tsx'), 'utf8');
  assert.match(privacy, /session recording/i);
  assert.match(privacy, /opaque account identifier/);
  assert.match(privacy, /Do Not Track and Global Privacy\s+Control turn analytics off/);
  assert.equal(privacy.includes('A project key alone does not start tracking'), false);
});

test('sdk privacy strips auth properties, encoded urls, and private attributes', () => {
  const output = sanitizeAnalyticsUrl('https://qa.invalid/auth/callback?code=ab&state=FL') || '';
  assert.equal(output.includes('code='), false);
  assert.equal(output.includes('state=FL'), false);
  assert.equal(output, 'https://qa.invalid/auth/callback');
  const event = sanitizeCaptureResult({
    event: '$autocapture',
    properties: {
      code: '123456',
      auth_code: '654321',
      stateCode: 'FL',
      $elements: [{ tag_name: 'button', 'attr__data-note': 'PRIVATE_NOTE', attr__id: 'safe' }],
    },
  });
  const json = JSON.stringify(event);
  assert.equal(json.includes('123456'), false);
  assert.equal(json.includes('654321'), false);
  assert.equal(json.includes('PRIVATE_'), false);
  assert.equal(event?.properties?.stateCode, 'FL');
  assert.equal(event?.properties?.$geoip_disable, true);
});

test('transport guard keeps posthog-js distinct_id and token inside event properties', () => {
  const distinctId = '11111111-1111-4111-8111-111111111111';
  const token = 'phc_test_project';
  const body = sanitizeAnalyticsRequestBody(
    JSON.stringify({
      api_key: token,
      batch: [
        {
          event: '$pageview',
          properties: {
            distinct_id: distinctId,
            token,
            api_key: token,
            $device_id: '22222222-2222-4222-8222-222222222222',
            $session_id: '33333333-3333-4333-8333-333333333333',
            $window_id: '44444444-4444-4444-8444-444444444444',
            $insert_id: '55555555-5555-4555-8555-555555555555',
            $lib: 'web',
            $lib_version: '1.234.0',
            $time: 1767193445000,
            $sent_at: '2026-12-31T15:04:05.000Z',
            $current_url: 'https://www.lendertrusthub.com/ask?q=origination+fee&code=abc123&state=FL',
            $pathname: '/ask',
            email: 'person@example.com',
            q: 'raw lender search',
            note: 'PRIVATE_PLAN_NOTE',
            $set: { token: 'AuthZ9x7', email: 'nested@example.com', distinct_id: distinctId },
          },
        },
      ],
    }),
  );
  assert.ok(body);
  const parsed = JSON.parse(body) as { batch: Array<{ properties: Record<string, unknown> }> };
  const properties = parsed.batch[0]?.properties;
  assert.equal(properties?.distinct_id, distinctId);
  assert.equal(properties?.token, token);
  assert.equal(properties?.api_key, token);
  assert.equal(properties?.$lib, 'web');
  assert.equal(properties?.$session_id, '33333333-3333-4333-8333-333333333333');
  assert.equal(properties?.email, undefined);
  assert.equal(properties?.q, undefined);
  assert.equal(properties?.note, undefined);
  assert.equal(JSON.stringify(properties?.$set).includes('AuthZ9x7'), false);
  assert.equal(JSON.stringify(properties?.$set).includes(distinctId), false);
  assert.equal(/person@example\.com|nested@example\.com|PRIVATE_|origination\+fee|abc123|AuthZ9x7|raw lender/.test(body), false);
  assert.equal(String(properties?.$current_url).includes('state=FL'), false);
});

test('replay transport leaves snapshot batches unchanged', () => {
  const packed = 'snapshot-bytes?keep%ZZ%this-and-$85,000';
  const raw = JSON.stringify({
    api_key: 'phc_test_project',
    batch: [
      {
        event: '$snapshot',
        properties: {
          distinct_id: '11111111-1111-4111-8111-111111111111',
          $snapshot_data: [{ cv: '2024-10', data: packed }],
        },
      },
    ],
  });
  assert.equal(sanitizeAnalyticsRequestBody(raw), raw);

  const mixed = sanitizeAnalyticsRequestBody(
    JSON.stringify({
      api_key: 'phc_test_project',
      batch: [
        {
          event: '$snapshot',
          properties: { $snapshot_data: [{ cv: '2024-10', data: packed }] },
        },
        {
          event: '$pageview',
          properties: {
            distinct_id: '11111111-1111-4111-8111-111111111111',
            email: 'person@example.com',
            note: 'PRIVATE_PLAN_NOTE',
          },
        },
      ],
    }),
  );
  assert.ok(mixed);
  assert.equal(mixed.includes(packed), true);
  assert.equal(mixed.includes('%ZZ'), true);
  assert.equal(/person@example\.com|PRIVATE_/.test(mixed), false);
});

test('personal finance displays are masked', () => {
  const read = (rel: string) => readFileSync(path.join(HERE, rel), 'utf8');
  const hq = read('../../components/my-lending/guest-lending-hq.tsx');
  const plans = read('../../components/my-lending/plans-library.tsx');
  const report = read('../../components/my-lending/coverage-report.tsx');
  const setup = read('../../components/my-lending/guided-plan-setup.tsx');
  const note = read('../../components/my-lending/private-research-note.tsx');
  const analyzer = read('../../components/tools/LoanEstimateAnalyzer.tsx');
  const compare = read('../../components/tools/LoanEstimateCompare.tsx');
  const metrics = read('../../components/calculators/shared/CalcMetrics.tsx');
  assert.match(hq, /data-ph-mask/);
  assert.match(hq, /Saved Loan Estimates[\s\S]{0,2500}data-ph-mask/);
  assert.match(hq, /Saved comparisons[\s\S]{0,2500}data-ph-mask/);
  assert.match(hq, /Calculator snapshots[\s\S]{0,800}data-ph-mask/);
  assert.match(plans, /data-ph-mask[\s\S]{0,2500}\{plan\.label\}/);
  assert.match(report, /data-ph-mask/);
  assert.match(setup, /data-ph-mask[\s\S]{0,500}suggestedLabel/);
  assert.match(note, /data-ph-mask/);
  assert.match(analyzer, /le-results-heading[\s\S]{0,80}data-ph-mask|data-ph-mask[\s\S]{0,200}le-results-heading/);
  assert.match(compare, /compare-matrix-heading/);
  assert.match(compare, /data-ph-mask/);
  assert.match(metrics, /data-ph-mask/);
  assert.match(hq, /data-ph-mask[\s\S]{0,6000}Status for \{l\.lenderName\}/);
  const dti = read('../../components/DTIAnalyzer.tsx');
  assert.match(dti, /aria-label="Debt-to-income result"/);
  assert.match(dti, /aria-valuetext=\{`\$\{status\.label\}/);
  assert.match(dti, /data-ph-mask/);
  assert.match(dti, /width: `\$\{Math\.min\(\(dti \/ 60\) \* 100, 100\)\}%`/);
});

function filteredLenderProperties(): Record<string, unknown> {
  return {
    token: 'phc_test_token',
    distinct_id: '11111111-1111-4111-8111-111111111111',
    $current_url: FILTERED_LENDERS_URL,
    $referrer: `https://example.com/from${FILTERED_LENDERS_PATH}`,
    $pathname: FILTERED_LENDERS_PATH,
    $prev_pageview_pathname: FILTERED_LENDERS_PATH,
    $initial_pathname: FILTERED_LENDERS_PATH,
    $session_entry_pathname: FILTERED_LENDERS_PATH,
    $initial_current_url: FILTERED_LENDERS_URL,
    $session_entry_url: FILTERED_LENDERS_URL,
    $entry_current_url: FILTERED_LENDERS_URL,
    $initial_referrer: FILTERED_LENDERS_URL,
    $session_entry_referrer: FILTERED_LENDERS_URL,
    $prev_pageview_url: FILTERED_LENDERS_URL,
    $elements_chain: `a:attr__href="${FILTERED_LENDERS_PATH}"nth-child="1"`,
    $set: {
      $current_url: FILTERED_LENDERS_URL,
      $initial_current_url: FILTERED_LENDERS_URL,
      $pathname: FILTERED_LENDERS_PATH,
      $initial_pathname: FILTERED_LENDERS_PATH,
    },
    $set_once: {
      $initial_referrer: FILTERED_LENDERS_URL,
      $session_entry_url: FILTERED_LENDERS_URL,
      $session_entry_pathname: FILTERED_LENDERS_PATH,
    },
  };
}

function assertSanitizedLenderEvent(event: { properties?: Record<string, unknown> } | null, label: string): void {
  assert.ok(event, label);
  const properties = event?.properties || {};
  assert.equal(properties.$current_url, ALLOWED_CAMPAIGN_URL, `${label} $current_url`);
  assertOnlyAllowedCampaignQuery(properties.$current_url, `${label} $current_url`);
  assertOnlyAllowedCampaignQuery(properties.$referrer, `${label} $referrer`);
  assertPathnameHasNoQuery(properties.$pathname, '/local-lenders', `${label} $pathname`);
  assertPathnameHasNoQuery(properties.$prev_pageview_pathname, '/local-lenders', `${label} $prev_pageview_pathname`);
  assertPathnameHasNoQuery(properties.$initial_pathname, '/local-lenders', `${label} $initial_pathname`);
  assertPathnameHasNoQuery(properties.$session_entry_pathname, '/local-lenders', `${label} $session_entry_pathname`);
  for (const key of [
    '$initial_current_url',
    '$session_entry_url',
    '$entry_current_url',
    '$initial_referrer',
    '$session_entry_referrer',
    '$prev_pageview_url',
  ]) {
    assert.equal(properties[key], ALLOWED_CAMPAIGN_URL, `${label} ${key}`);
  }
  const chain = String(properties.$elements_chain || '');
  assert.equal(chain.includes('zip=33301'), false, `${label} $elements_chain zip`);
  assert.equal(chain.includes('loanType=fha'), false, `${label} $elements_chain loanType`);
  assert.equal(chain.includes('gclid=abc'), false, `${label} $elements_chain gclid`);
  assert.equal(chain.includes('#rates'), false, `${label} $elements_chain hash`);
  assert.equal(chain.includes('q=mortgage'), false, `${label} $elements_chain q`);
  const set = properties.$set as Record<string, unknown>;
  const once = properties.$set_once as Record<string, unknown>;
  assert.equal(set.$current_url, ALLOWED_CAMPAIGN_URL, `${label} $set.$current_url`);
  assert.equal(set.$initial_current_url, ALLOWED_CAMPAIGN_URL, `${label} $set.$initial_current_url`);
  assertPathnameHasNoQuery(set.$pathname, '/local-lenders', `${label} $set.$pathname`);
  assertPathnameHasNoQuery(set.$initial_pathname, '/local-lenders', `${label} $set.$initial_pathname`);
  assert.equal(once.$initial_referrer, ALLOWED_CAMPAIGN_URL, `${label} $set_once.$initial_referrer`);
  assert.equal(once.$session_entry_url, ALLOWED_CAMPAIGN_URL, `${label} $set_once.$session_entry_url`);
  assertPathnameHasNoQuery(once.$session_entry_pathname, '/local-lenders', `${label} $set_once.$session_entry_pathname`);
}

test('query allowlist keeps only utm_source, utm_medium, and utm_campaign', () => {
  assert.equal(sanitizeAnalyticsUrl(FILTERED_LENDERS_URL), ALLOWED_CAMPAIGN_URL);
  assert.equal(sanitizeAnalyticsPathname(FILTERED_LENDERS_PATH), '/local-lenders');
  assert.equal(
    sanitizeAnalyticsUrl('https://www.lendertrusthub.com/local-lenders?UTM_SOURCE=newsletter&utm_source=ok'),
    'https://www.lendertrusthub.com/local-lenders?utm_source=ok',
  );
  assert.equal(
    sanitizeAnalyticsUrl('https://www.lendertrusthub.com/local-lenders?utm_source=bad%20value&utm_medium=email'),
    'https://www.lendertrusthub.com/local-lenders?utm_medium=email',
  );
  assert.equal(
    sanitizeAnalyticsUrl('https://www.lendertrusthub.com/local-lenders?utm_campaign=a%40b.c'),
    'https://www.lendertrusthub.com/local-lenders',
  );
  assert.equal(POSTHOG_INIT_CONFIG.save_campaign_params, false);
});

test('pageview, autocapture, profile_saved, and profile_viewed strip non-allowlisted query params', () => {
  for (const eventName of ['$pageview', '$autocapture', 'profile_saved', 'profile_viewed'] as const) {
    const event = sanitizeCaptureResult({
      event: eventName,
      properties: filteredLenderProperties(),
      $set: {
        $current_url: FILTERED_LENDERS_URL,
        $pathname: FILTERED_LENDERS_PATH,
      },
      $set_once: {
        $initial_current_url: FILTERED_LENDERS_URL,
        $initial_pathname: FILTERED_LENDERS_PATH,
      },
    });
    assertSanitizedLenderEvent(event, eventName);
    assert.equal(event?.$set?.$current_url, ALLOWED_CAMPAIGN_URL, `${eventName} top-level $set`);
    assertPathnameHasNoQuery(event?.$set?.$pathname, '/local-lenders', `${eventName} top-level $set pathname`);
    assert.equal(event?.$set_once?.$initial_current_url, ALLOWED_CAMPAIGN_URL, `${eventName} top-level $set_once`);
    assertPathnameHasNoQuery(
      event?.$set_once?.$initial_pathname,
      '/local-lenders',
      `${eventName} top-level $set_once pathname`,
    );
  }
});

test('transport guard keeps only allowlisted campaign params', () => {
  const body = sanitizeAnalyticsRequestBody(
    JSON.stringify({
      api_key: 'phc_test_project',
      batch: [
        {
          event: '$pageview',
          properties: filteredLenderProperties(),
          $set: { $current_url: FILTERED_LENDERS_URL, $pathname: FILTERED_LENDERS_PATH },
          $set_once: { $initial_referrer: FILTERED_LENDERS_URL, $initial_pathname: FILTERED_LENDERS_PATH },
        },
        {
          event: '$autocapture',
          properties: filteredLenderProperties(),
        },
        {
          event: 'profile_saved',
          properties: filteredLenderProperties(),
        },
        {
          event: 'profile_viewed',
          properties: filteredLenderProperties(),
        },
      ],
    }),
  );
  assert.ok(body);
  const parsed = JSON.parse(body) as {
    batch: Array<{
      event: string;
      properties: Record<string, unknown>;
      $set?: Record<string, unknown>;
      $set_once?: Record<string, unknown>;
    }>;
  };
  for (const event of parsed.batch) {
    assertSanitizedLenderEvent(event, `transport ${event.event}`);
  }
  assert.equal(parsed.batch[0]?.$set?.$current_url, ALLOWED_CAMPAIGN_URL);
  assertPathnameHasNoQuery(parsed.batch[0]?.$set?.$pathname, '/local-lenders', 'transport top-level $set pathname');
  assert.equal(parsed.batch[0]?.$set_once?.$initial_referrer, ALLOWED_CAMPAIGN_URL);
  assertPathnameHasNoQuery(
    parsed.batch[0]?.$set_once?.$initial_pathname,
    '/local-lenders',
    'transport top-level $set_once pathname',
  );
  for (const marker of ['zip=33301', 'loanType=fha', 'creditTier=fair', 'gclid=abc', 'utm_term=x', 'q=mortgage', '#rates']) {
    assert.equal(body.includes(marker), false, `transport body still has ${marker}`);
  }
});

test('campaign, click-ID, and search-keyword properties are stripped except safe utm keys', () => {
  const event = sanitizeCaptureResult({
    event: '$identify',
    properties: {
      token: 'phc_test_token',
      distinct_id: '11111111-1111-4111-8111-111111111111',
      utm_source: 'newsletter',
      utm_medium: 'email',
      utm_campaign: 'jan',
      utm_term: 'MARK_term',
      utm_content: 'MARK_content',
      gclid: 'MARK_gclid',
      fbclid: 'MARK_fbclid',
      msclkid: 'MARK_msclkid',
      gad_source: 'MARK_gad',
      ph_keyword: 'MARK_search',
      $search_engine: 'google',
      $session_entry_utm_term: 'MARK_term',
      $session_entry_gclid: 'MARK_gclid',
      $session_entry_ph_keyword: 'MARK_search',
      $set: {
        utm_source: 'newsletter',
        utm_term: 'MARK_term',
        $initial_utm_campaign: 'jan',
      },
      $set_once: {
        $initial_utm_term: 'MARK_term',
        $initial_gclid: 'MARK_gclid',
        $initial_ph_keyword: 'MARK_search',
        $initial_search_engine: 'google',
        utm_medium: 'email',
      },
    },
    $set: { utm_campaign: 'jan', fbclid: 'MARK_fbclid' },
    $set_once: { $initial_utm_source: 'newsletter', msclkid: 'MARK_msclkid', $initial_utm_source_bad: 'x' },
  });
  const json = JSON.stringify(event);
  assert.equal(event?.properties?.utm_source, 'newsletter');
  assert.equal(event?.properties?.utm_medium, 'email');
  assert.equal(event?.properties?.utm_campaign, 'jan');
  for (const marker of ['MARK_term', 'MARK_content', 'MARK_gclid', 'MARK_fbclid', 'MARK_msclkid', 'MARK_gad', 'MARK_search']) {
    assert.equal(json.includes(marker), false, marker);
  }
  for (const key of [
    'utm_term',
    'utm_content',
    'gclid',
    'fbclid',
    'msclkid',
    'ph_keyword',
    '$search_engine',
    '$session_entry_utm_term',
    '$initial_utm_term',
    '$initial_gclid',
    '$initial_ph_keyword',
    '$initial_search_engine',
    '$initial_utm_source',
    '$initial_utm_campaign',
  ]) {
    assert.equal(json.includes(`"${key}"`), false, key);
  }

  const transport = sanitizeAnalyticsRequestBody(
    JSON.stringify({
      api_key: 'phc_test_project',
      person_properties: {
        $initial_utm_term: 'MARK_term',
        $initial_gclid: 'MARK_gclid',
        $initial_ph_keyword: 'MARK_search',
        $initial_utm_source: 'newsletter',
        utm_campaign: 'jan',
      },
      batch: [
        {
          event: '$pageview',
          properties: {
            distinct_id: '11111111-1111-4111-8111-111111111111',
            token: 'phc_test_project',
            utm_source: 'newsletter',
            utm_term: 'MARK_term',
            gclid: 'MARK_gclid',
            ph_keyword: 'MARK_search',
            $search_engine: 'google',
          },
          $set_once: { $initial_fbclid: 'MARK_fbclid', utm_medium: 'email' },
        },
      ],
    }),
  );
  assert.ok(transport);
  assert.equal(transport.includes('MARK_'), false);
  assert.equal(transport.includes('utm_term'), false);
  assert.equal(transport.includes('gclid'), false);
  assert.equal(transport.includes('ph_keyword'), false);
  assert.equal(transport.includes('$search_engine'), false);
  assert.match(transport, /"utm_source":"newsletter"/);
  assert.match(transport, /"utm_medium":"email"/);
  assert.match(transport, /"utm_campaign":"jan"/);
});

const CALCULATOR_QUERY_URL =
  'https://www.lendertrusthub.com/calculator?loan=350000&rate=6.5&creditTier=good&loanType=fha&from=x';
const CALCULATOR_PATH = '/calculator?loan=350000&rate=6.5&creditTier=good&loanType=fha&from=x';
const CALCULATOR_STRIPPED_URL = 'https://www.lendertrusthub.com/calculator';
const CALCULATOR_PARAM_MARKERS = ['loan', 'rate', 'creditTier', 'loanType', 'from'] as const;

function assertNoCalculatorParamSubstrings(payload: unknown, label: string): void {
  const json = JSON.stringify(payload);
  for (const marker of CALCULATOR_PARAM_MARKERS) {
    assert.equal(json.includes(marker), false, `${label} still has ${marker}`);
  }
}

test('calculator pageview strips loan and rate query params from URL properties', () => {
  const event = sanitizeCaptureResult({
    event: '$pageview',
    properties: {
      token: 'phc_test_token',
      distinct_id: '11111111-1111-4111-8111-111111111111',
      $current_url: CALCULATOR_QUERY_URL,
      $referrer: CALCULATOR_QUERY_URL,
      $pathname: CALCULATOR_PATH,
      $prev_pageview_pathname: CALCULATOR_PATH,
      $session_entry_url: CALCULATOR_QUERY_URL,
      $initial_current_url: CALCULATOR_QUERY_URL,
      $el_text: CALCULATOR_QUERY_URL,
      attr__href: CALCULATOR_PATH,
      $elements: [{ tag_name: 'a', attr__href: CALCULATOR_QUERY_URL, href: CALCULATOR_QUERY_URL, $el_text: CALCULATOR_QUERY_URL }],
      $elements_chain: `a:attr__href="${CALCULATOR_QUERY_URL}"nth-child="1"`,
      $set: {
        $current_url: CALCULATOR_QUERY_URL,
        $pathname: CALCULATOR_PATH,
      },
      $set_once: {
        $initial_current_url: CALCULATOR_QUERY_URL,
        $session_entry_url: CALCULATOR_QUERY_URL,
      },
    },
    $set: { $current_url: CALCULATOR_QUERY_URL },
    $set_once: { $initial_current_url: CALCULATOR_QUERY_URL },
  });
  assert.ok(event);
  assert.equal(event?.properties?.$current_url, CALCULATOR_STRIPPED_URL);
  assert.equal(event?.properties?.$referrer, CALCULATOR_STRIPPED_URL);
  assert.equal((event?.properties?.$set as Record<string, unknown>).$current_url, CALCULATOR_STRIPPED_URL);
  assert.equal((event?.properties?.$set_once as Record<string, unknown>).$initial_current_url, CALCULATOR_STRIPPED_URL);
  assert.equal(event?.$set?.$current_url, CALCULATOR_STRIPPED_URL);
  assert.equal(event?.$set_once?.$initial_current_url, CALCULATOR_STRIPPED_URL);
  assert.equal(event?.properties?.$pathname, '/calculator');
  assert.equal(event?.properties?.$prev_pageview_pathname, '/calculator');
  assert.equal(event?.properties?.$session_entry_url, CALCULATOR_STRIPPED_URL);
  assertNoCalculatorParamSubstrings(event, 'calculator pageview');
});

test('utm_source, utm_medium, and utm_campaign survive calculator query stripping', () => {
  const withUtms = `${CALCULATOR_QUERY_URL}&utm_source=newsletter&utm_medium=email&utm_campaign=jan`;
  const event = sanitizeCaptureResult({
    event: '$pageview',
    properties: {
      token: 'phc_test_token',
      distinct_id: '11111111-1111-4111-8111-111111111111',
      $current_url: withUtms,
      $referrer: withUtms,
      $set: { $current_url: withUtms },
      $set_once: { $initial_current_url: withUtms },
    },
  });
  const kept = 'https://www.lendertrusthub.com/calculator?utm_source=newsletter&utm_medium=email&utm_campaign=jan';
  assert.equal(event?.properties?.$current_url, kept);
  assert.equal(event?.properties?.$referrer, kept);
  assert.equal((event?.properties?.$set as Record<string, unknown>).$current_url, kept);
  assert.equal((event?.properties?.$set_once as Record<string, unknown>).$initial_current_url, kept);
  const json = JSON.stringify(event);
  assert.match(json, /utm_source=newsletter/);
  assert.match(json, /utm_medium=email/);
  assert.match(json, /utm_campaign=jan/);
  assertNoCalculatorParamSubstrings(event, 'calculator utm pageview');
});

test('identify without hub or environment is stamped from the shared sanitizer', () => {
  resetRuntimeAnalyticsEnvironmentForTests();
  setRuntimeAnalyticsEnvironment('preview');
  try {
    const event = sanitizeCaptureResult({
      event: '$identify',
      properties: {
        token: 'phc_test_token',
        distinct_id: '11111111-1111-4111-8111-111111111111',
        $current_url: CALCULATOR_QUERY_URL,
      },
    });
    assert.equal(event?.properties?.hub, 'lender');
    assert.equal(event?.properties?.environment, 'preview');
    assert.equal(event?.properties?.environment, analyticsEnvironment());
    assert.equal(event?.properties?.$current_url, CALCULATOR_STRIPPED_URL);
    assertNoCalculatorParamSubstrings(event, 'identify');
  } finally {
    resetRuntimeAnalyticsEnvironmentForTests();
  }
});

test('identify, set, set_once, groupidentify, and pageleave carry hub and environment', () => {
  resetRuntimeAnalyticsEnvironmentForTests();
  setRuntimeAnalyticsEnvironment('production');
  try {
    for (const eventName of ['$identify', '$set', '$set_once', '$groupidentify', '$pageleave'] as const) {
      const event = sanitizeCaptureResult({
        event: eventName,
        properties: {
          token: 'phc_test_token',
          distinct_id: '11111111-1111-4111-8111-111111111111',
        },
      });
      assert.equal(event?.properties?.hub, 'lender', eventName);
      assert.equal(event?.properties?.environment, 'production', eventName);
    }
  } finally {
    resetRuntimeAnalyticsEnvironmentForTests();
  }
});

test('replay network requests and heatmap URLs drop calculator query params', () => {
  const masked = POSTHOG_INIT_CONFIG.session_recording.maskCapturedNetworkRequestFn({
    name: CALCULATOR_QUERY_URL,
  });
  assert.equal(masked.name, CALCULATOR_STRIPPED_URL);
  assert.equal(sanitizeCapturedNetworkRequest({ name: CALCULATOR_QUERY_URL }).name, CALCULATOR_STRIPPED_URL);
  assertNoCalculatorParamSubstrings(masked, 'masked network request');

  const heatmap = sanitizeCaptureResult({
    event: '$$heatmap',
    properties: {
      distinct_id: '11111111-1111-4111-8111-111111111111',
      $current_url: CALCULATOR_QUERY_URL,
      $heatmap_data: {
        [CALCULATOR_QUERY_URL]: [{ x: 4, y: 8, type: 'click' }],
      },
    },
  });
  assert.ok(heatmap);
  assert.equal(heatmap?.properties?.$current_url, CALCULATOR_STRIPPED_URL);
  assert.deepEqual(Object.keys(heatmap?.properties?.$heatmap_data as Record<string, unknown>), [CALCULATOR_STRIPPED_URL]);
  assert.equal(heatmap?.properties?.hub, 'lender');
  assertNoCalculatorParamSubstrings(heatmap, 'heatmap');

  const transport = sanitizeAnalyticsRequestBody(
    JSON.stringify({
      api_key: 'phc_test_project',
      batch: [
        {
          event: '$$heatmap',
          properties: {
            distinct_id: '11111111-1111-4111-8111-111111111111',
            $current_url: CALCULATOR_QUERY_URL,
            $heatmap_data: {
              [CALCULATOR_QUERY_URL]: [{ x: 4, y: 8, type: 'click' }],
            },
          },
        },
      ],
    }),
  );
  assert.ok(transport);
  assertNoCalculatorParamSubstrings(transport, 'heatmap transport');
  assert.match(transport, /"hub":"lender"/);
});

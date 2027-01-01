/**
 * Offline posthog-js 1.447.7 capture path. Requests stay in-process.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM, VirtualConsole } from 'jsdom';
import { POSTHOG_INIT_CONFIG } from './posthog-browser';
import { installAnalyticsTransportGuard, sanitizeCaptureResult } from './privacy';

const PAGE_URL =
  'https://www.lendertrusthub.com/local-lenders?utm_source=newsletter&utm_medium=email&utm_campaign=jan&utm_term=MARK_term&utm_content=MARK_content&gclid=MARK_gclid&fbclid=MARK_fbclid&msclkid=MARK_msclkid#rates';
const REFERRER = 'https://www.google.com/search?q=MARK_search';
const DISALLOWED = [
  'utm_term',
  'utm_content',
  'gclid',
  'fbclid',
  'msclkid',
  'MARK_term',
  'MARK_content',
  'MARK_gclid',
  'MARK_fbclid',
  'MARK_msclkid',
  'MARK_search',
  'ph_keyword',
  '$search_engine',
  '$initial_utm_term',
  '$initial_gclid',
  '$session_entry_utm_term',
  '$session_entry_gclid',
];

function installDom(): JSDOM {
  const dom = new JSDOM('<!doctype html><html><body><a id="link" href="/local-lenders">next</a></body></html>', {
    url: PAGE_URL,
    referrer: REFERRER,
    pretendToBeVisual: true,
    virtualConsole: new VirtualConsole(),
  });
  const win = dom.window;
  const assign = (key: string, value: unknown) => {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  };
  assign('window', win);
  assign('document', win.document);
  assign('navigator', win.navigator);
  assign('location', win.location);
  assign('localStorage', win.localStorage);
  assign('sessionStorage', win.sessionStorage);
  assign('history', win.history);
  assign('HTMLElement', win.HTMLElement);
  assign('Node', win.Node);
  assign('MutationObserver', win.MutationObserver);
  assign('XMLHttpRequest', win.XMLHttpRequest);
  assign('Blob', win.Blob);
  assign('File', win.File);
  assign('FormData', win.FormData);
  assign('Headers', win.Headers ?? globalThis.Headers);
  assign('Request', win.Request ?? globalThis.Request);
  assign('Response', win.Response ?? globalThis.Response);
  assign('getComputedStyle', win.getComputedStyle.bind(win));
  Object.defineProperty(win.navigator, 'webdriver', { configurable: true, value: false });
  Object.defineProperty(win.navigator, 'userAgent', {
    configurable: true,
    value:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  });
  win.matchMedia = () =>
    ({
      matches: false,
      media: '',
      onchange: null,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() {
        return false;
      },
    }) as MediaQueryList;
  return dom;
}

function decodeBody(body: unknown): unknown {
  if (body == null) return null;
  const text = typeof body === 'string' ? body : Buffer.from(body as ArrayBuffer).toString('utf8');
  try {
    return JSON.parse(text);
  } catch {
    try {
      const params = new URLSearchParams(text);
      const data = params.get('data');
      if (data) return JSON.parse(Buffer.from(data, 'base64').toString('utf8'));
    } catch {
      /* keep raw text */
    }
    return text;
  }
}

function collectCampaignKeys(value: unknown, found = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) collectCampaignKeys(item, found);
    return found;
  }
  if (typeof value === 'string') {
    for (const match of value.matchAll(/[?&](utm_[^=&#]+|gclid|fbclid|msclkid|gad_source|mc_cid|ph_keyword)=/gi)) {
      if (match[1]) found.add(match[1]);
    }
    return found;
  }
  if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (/utm_|gclid|fbclid|msclkid|ph_keyword|search_engine|gad_source|mc_cid/i.test(key)) found.add(key);
      collectCampaignKeys(child, found);
    }
  }
  return found;
}

function assertOnlyAllowedUtms(payload: unknown, label: string): void {
  const json = JSON.stringify(payload);
  for (const marker of DISALLOWED) {
    assert.equal(json.includes(marker), false, `${label} still has ${marker}`);
  }
  const keys = [...collectCampaignKeys(payload)];
  for (const key of keys) {
    assert.equal(
      key === 'utm_source' || key === 'utm_medium' || key === 'utm_campaign',
      true,
      `${label} unexpected campaign key ${key}`,
    );
  }
}

test('real posthog-js capture keeps only utm_source, utm_medium, and utm_campaign', async () => {
  const previous = {
    key: process.env.NEXT_PUBLIC_POSTHOG_KEY,
    host: process.env.NEXT_PUBLIC_POSTHOG_HOST,
    vercel: process.env.NEXT_PUBLIC_VERCEL_ENV,
  };
  process.env.NEXT_PUBLIC_POSTHOG_KEY = 'phc_local_sdk_dummy';
  process.env.NEXT_PUBLIC_POSTHOG_HOST = 'https://collector.example.test';
  process.env.NEXT_PUBLIC_VERCEL_ENV = 'production';

  const dom = installDom();
  const captured: unknown[] = [];
  const win = dom.window;
  win.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    captured.push(decodeBody(init?.body ?? null));
    return new win.Response(JSON.stringify({ status: 1, featureFlags: {}, flags: {} }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof win.fetch;
  win.navigator.sendBeacon = ((url: string | URL, data?: BodyInit | null) => {
    captured.push(decodeBody(data ?? null));
    return true;
  }) as typeof win.navigator.sendBeacon;

  installAnalyticsTransportGuard();
  const posthog = (await import('posthog-js')).default;
  posthog.init('phc_local_sdk_dummy', {
    ...POSTHOG_INIT_CONFIG,
    custom_campaign_params: [...POSTHOG_INIT_CONFIG.custom_campaign_params],
    api_host: 'https://collector.example.test',
    persistence: 'localStorage',
    disable_session_recording: true,
    capture_pageview: false,
    before_send: (event) => sanitizeCaptureResult(event),
    loaded: () => undefined,
  });

  const sanitized: unknown[] = [];
  const originalBeforeSend = posthog.config.before_send;
  posthog.set_config({
    before_send: (event) => {
      const next = typeof originalBeforeSend === 'function' ? originalBeforeSend(event) : event;
      if (next) sanitized.push(JSON.parse(JSON.stringify(next)));
      return next;
    },
  });

  posthog.capture('$pageview', { $current_url: PAGE_URL, $referrer: REFERRER });
  posthog.capture('$autocapture', {
    $current_url: PAGE_URL,
    $referrer: REFERRER,
    $event_type: 'click',
    $elements_chain: `a:attr__href="${PAGE_URL}"`,
  });
  const link = win.document.getElementById('link');
  link?.addEventListener('click', (event: Event) => event.preventDefault());
  link?.dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true }));
  posthog.capture('profile_viewed', { surface: 'sdk_privacy' });
  posthog.capture('profile_saved', { surface: 'sdk_privacy' }, { send_instantly: true, transport: 'sendBeacon' });
  await new Promise((resolve) => setTimeout(resolve, 400));

  assert.equal(POSTHOG_INIT_CONFIG.save_campaign_params, false);
  assert.deepEqual(POSTHOG_INIT_CONFIG.custom_campaign_params, []);
  assert.ok(sanitized.length >= 3, `expected SDK events, got ${sanitized.length}`);
  for (const event of sanitized) assertOnlyAllowedUtms(event, 'before_send');
  for (const body of captured) {
    if (body) assertOnlyAllowedUtms(body, 'transport');
  }

  const serialized = JSON.stringify({ sanitized, captured });
  const campaignKeys = [...collectCampaignKeys({ sanitized, captured })].sort();
  assert.deepEqual(campaignKeys, ['utm_campaign', 'utm_medium', 'utm_source']);
  assert.match(serialized, /utm_source=newsletter/);
  assert.match(serialized, /utm_medium=email/);
  assert.match(serialized, /utm_campaign=jan/);
  console.log(
    'SDK_PRIVACY_PROBE',
    JSON.stringify({
      events: sanitized.map((event) => (event as { event?: string }).event),
      campaignKeys,
    }),
  );

  await posthog.shutdown();
  posthog.reset();
  dom.window.close();
  if (previous.key === undefined) delete process.env.NEXT_PUBLIC_POSTHOG_KEY;
  else process.env.NEXT_PUBLIC_POSTHOG_KEY = previous.key;
  if (previous.host === undefined) delete process.env.NEXT_PUBLIC_POSTHOG_HOST;
  else process.env.NEXT_PUBLIC_POSTHOG_HOST = previous.host;
  if (previous.vercel === undefined) delete process.env.NEXT_PUBLIC_VERCEL_ENV;
  else process.env.NEXT_PUBLIC_VERCEL_ENV = previous.vercel;
});

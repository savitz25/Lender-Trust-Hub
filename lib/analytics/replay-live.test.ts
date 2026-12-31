/**
 * Production-build replay proof against a local fake PostHog server.
 * The dummy key never leaves this machine. localhost stays disabled in the
 * product, so the page is opened as lender-proof.example mapped to 127.0.0.1.
 */
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { createReadStream, existsSync, readdirSync, readFileSync, rmSync, statSync, statfsSync } from 'node:fs';
import { createServer, type IncomingMessage } from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const TOKEN = 'phc_lender_replay_dummy';
const HOSTNAME = 'lender-proof.example';
// HeadlessChrome is on PostHog's blocked user-agent list. The product must
// not set opt_out_useragent_filter; the proof browser pretends to be Chrome.
const CHROME_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const DISK_FLOOR = 15 * 1024 * 1024 * 1024;
const SEARCH_A = 'zebraquokkaplum';
const SEARCH_B = 'plumquokkazebra';
const AUTH_CODE = 'codequokkazebra';
const AUTH_EMAIL = 'mailquokkazebra@example.test';
const PLAN_LABEL = 'planzebraquokka';
const PLAN_NOTE = 'notezebraquokka';
const LENDER_NAME = 'lenderzebraquokka';
const LENDER_SLUG = 'quokkalender';
const MARKERS = [SEARCH_A, SEARCH_B, AUTH_CODE, AUTH_EMAIL, PLAN_LABEL, PLAN_NOTE, LENDER_NAME, LENDER_SLUG];
const LOAN_AMOUNT = '184237';
const LOAN_RATE = '6.41';
const LOAN_ORIGINATION = '4321';

type Captured = { url: string; text: string; replay: boolean; valid: boolean };

function diskFree(): number {
  const root = process.platform === 'win32' ? 'C:\\' : '/';
  const stats = statfsSync(root);
  return Number(stats.bavail) * Number(stats.bsize);
}

function clientBundleContains(needle: string): boolean {
  const root = path.join(ROOT, '.next');
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    if (!dir || !existsSync(dir)) continue;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== 'cache') stack.push(full);
        continue;
      }
      if (!entry.name.endsWith('.js')) continue;
      if (statSync(full).size > 12_000_000) continue;
      if (readFileSync(full).includes(needle)) return true;
    }
  }
  return false;
}

function chromePath(): string {
  const fromEnv = process.env.CHROME_PATH;
  if (fromEnv && existsSync(fromEnv)) return fromEnv;
  const candidates = [
    path.join(process.env.PROGRAMFILES || 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(process.env.LOCALAPPDATA || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ];
  const found = candidates.find((candidate) => candidate && existsSync(candidate));
  if (found) return found;
  const cacheRoots = [
    path.join(process.env.HOME || '', '.cache', 'ms-playwright'),
    path.join(process.env.LOCALAPPDATA || '', 'ms-playwright'),
  ];
  for (const root of cacheRoots) {
    if (!root || !existsSync(root)) continue;
    const stack = [root];
    while (stack.length) {
      const dir = stack.pop();
      if (!dir) continue;
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) stack.push(full);
        else if (entry.name === 'chrome' || entry.name === 'chrome.exe') return full;
      }
    }
  }
  throw new Error('Chrome was not found');
}

function inflateLatin1(text: string): string | null {
  const buf = Buffer.from(text, 'latin1');
  if (buf.length < 2 || buf[0] !== 0x1f || buf[1] !== 0x8b) return null;
  try {
    return zlib.gunzipSync(buf).toString('utf8');
  } catch {
    return null;
  }
}

function privateValuePattern(value: string): RegExp | null {
  // Plain numbers also occur in rrweb node ids, SVG namespaces, and unicode ranges.
  // A private amount is a quoted attribute or text value, or a positioning style.
  if (!/^\d+(?:\.\d+)?$/.test(value)) return null;
  const escaped = value.replace(/\./g, '\\.');
  return new RegExp(
    `["']${escaped}["']|(?:width|min-width|max-width|height|left|right|top|bottom|flex-basis|transform)\\s*:\\s*[^;"]{0,80}?${escaped}`,
    'g',
  );
}

function exactRecordedValue(haystack: string, value: string): boolean {
  if (!value) return false;
  if (!/^\d+(?:\.\d+)?$/.test(value)) return haystack.includes(value);
  const escaped = value.replace(/\./g, '\\.');
  const attribute = new RegExp(
    `["']?(?:aria-valuenow|aria-valuetext|value|placeholder|title|alt|label|data-searched-name|data-journey-src|data-journey-state|data-journey-county|data-embed-src|data-entity)["']?\\s*[:=]\\s*["']${escaped}["']`,
    'i',
  );
  const textNode = new RegExp(`(?:>|"textContent"\\s*:\\s*")\\s*${escaped}\\s*(?:<|")`);
  const style = new RegExp(
    `(?:^|[;{\\s"'])(?:width|min-width|max-width|height|left|right|top|bottom|flex-basis|transform)\\s*:\\s*[^;"]{0,40}?(?<![\\d.])${escaped}(?![\\d.])`,
    'i',
  );
  return attribute.test(haystack) || textNode.test(haystack) || style.test(haystack);
}

function privateValueContexts(haystack: string, value: string): string[] {
  const contexts: string[] = [];
  const pattern = privateValuePattern(value);
  if (!pattern) {
    const at = haystack.indexOf(value);
    if (at >= 0) contexts.push(haystack.slice(Math.max(0, at - 90), at + value.length + 90));
    return contexts;
  }
  pattern.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(haystack)) && contexts.length < 4) {
    const at = match.index;
    contexts.push(haystack.slice(Math.max(0, at - 90), at + value.length + 90));
  }
  return contexts;
}

function decompressedReplayText(text: string): string {
  const pieces: string[] = [];
  const visit = (value: unknown, depth = 0): void => {
    if (depth > 14 || value == null) return;
    if (typeof value === 'string') {
      const inflated = inflateLatin1(value);
      if (inflated) {
        pieces.push(inflated);
        try {
          visit(JSON.parse(inflated), depth + 1);
        } catch {
          /* The inflated bytes are still searched as text. */
        }
        return;
      }
      pieces.push(value);
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1);
      return;
    }
    if (typeof value === 'object') {
      for (const item of Object.values(value)) visit(item, depth + 1);
    }
  };
  try {
    visit(JSON.parse(text));
  } catch {
    pieces.push(text);
  }
  return pieces.join('\n');
}

function collectText(value: unknown, out: string[], depth = 0): void {
  if (depth > 14 || value == null) return;
  if (typeof value === 'string') {
    out.push(value);
    const inflated = inflateLatin1(value);
    if (inflated) {
      out.push(inflated);
      try {
        collectText(JSON.parse(inflated), out, depth + 1);
      } catch {
        /* The inflated bytes are still searched as text. */
      }
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectText(item, out, depth + 1);
    return;
  }
  if (typeof value === 'object') {
    for (const item of Object.values(value)) collectText(item, out, depth + 1);
  }
}

function payloadHasSnapshot(text: string): boolean {
  if (text.includes('"$snapshot"') || text.includes('"$snapshot_items"')) return true;
  const inflated = decompressedReplayText(text);
  return inflated.includes('"$snapshot"') || inflated.includes('"$snapshot_items"');
}

function payloadHasHeatmap(text: string): boolean {
  if (text.includes('"$$heatmap"') || text.includes('"$heatmap"') || text.includes('"$heatmap_data"')) return true;
  const inflated = decompressedReplayText(text);
  return inflated.includes('"$$heatmap"') || inflated.includes('"$heatmap"') || inflated.includes('"$heatmap_data"');
}

function heatmapQueryLeak(text: string): boolean {
  const hay = `${text}\n${decompressedReplayText(text)}`;
  return /[?&](?:q|code|email)=/i.test(hay);
}

function decodeBody(buf: Buffer, encoding: string | undefined): string {
  const gzip = encoding === 'gzip' || (buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b);
  const raw = gzip ? zlib.gunzipSync(buf) : buf;
  const text = raw.toString('utf8');
  if (text.startsWith('data=')) {
    const binary = Buffer.from(decodeURIComponent(text.slice(5)), 'base64');
    return binary.toString('utf8');
  }
  return text;
}

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function bakedPosthogPort(): number | null {
  const root = path.join(ROOT, '.next');
  const stack = [root];
  const needle = `http://${HOSTNAME}:`;
  while (stack.length) {
    const dir = stack.pop();
    if (!dir || !existsSync(dir)) continue;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== 'cache' && entry.name !== 'dev') stack.push(full);
        continue;
      }
      if (!entry.name.endsWith('.js') || statSync(full).size > 4_000_000) continue;
      const text = readFileSync(full, 'utf8');
      const match = text.match(new RegExp(`${needle.replace(/[.]/g, '\\.')}(\\d+)`));
      if (match) return Number(match[1]);
    }
  }
  return null;
}

function startFakePosthog(port = 0): Promise<{ port: number; posts: Captured[]; hits: string[]; close: () => Promise<void> }> {
  const posts: Captured[] = [];
  const hits: string[] = [];
  const recorder = path.join(ROOT, 'node_modules', 'posthog-js', 'dist', 'lazy-recorder.js');
  const config = {
    sessionRecording: { sampleRate: null, minimumDurationMilliseconds: null },
    hasFeatureFlags: false,
    capturePerformance: false,
    heatmaps: true,
  };
  const decide = {
    ...config,
    featureFlags: {},
    supportedCompression: ['gzip', 'gzip-js'],
  };
  const server = createServer(async (req, res) => {
    const url = req.url || '/';
    hits.push(`${req.method || 'GET'} ${url}`);
    res.setHeader('access-control-allow-origin', '*');
    res.setHeader('access-control-allow-methods', 'GET,POST,OPTIONS');
    res.setHeader('access-control-allow-headers', '*');
    res.setHeader('access-control-allow-private-network', 'true');
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }
    if (url.includes('/config.js')) {
      const js =
        'window._POSTHOG_REMOTE_CONFIG=window._POSTHOG_REMOTE_CONFIG||{};' +
        `window._POSTHOG_REMOTE_CONFIG[${JSON.stringify(TOKEN)}]={config:${JSON.stringify(config)}};`;
      res.writeHead(200, { 'content-type': 'application/javascript', 'cache-control': 'no-store' });
      res.end(js);
      return;
    }
    if (url.includes('/config')) {
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(config));
      return;
    }
    if (url.includes('/decide') || url.includes('/flags')) {
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(decide));
      return;
    }
    if (url.includes('lazy-recorder') || url.includes('/recorder')) {
      res.writeHead(200, { 'content-type': 'application/javascript', 'cache-control': 'no-store' });
      createReadStream(recorder).pipe(res);
      return;
    }
    if (req.method === 'POST') {
      const buf = await readBody(req);
      let text = '';
      let replay = false;
      let valid = false;
      try {
        text = decodeBody(buf, String(req.headers['content-encoding'] || ''));
        const parsed = JSON.parse(text) as unknown;
        valid = parsed !== null && typeof parsed === 'object';
        const pieces: string[] = [];
        collectText(parsed, pieces);
        replay = payloadHasSnapshot(text);
      } catch {
        text = buf.toString('utf8');
        valid = false;
      }
      posts.push({ url, text, replay, valid });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"status":1}');
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{}');
  });
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(port, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        reject(new Error('fake PostHog did not bind'));
        return;
      }
      resolve({
        port: address.port,
        posts,
        hits,
        close: () =>
          new Promise((done) => {
            server.close(() => done());
          }),
      });
    });
  });
}

function run(command: string, args: string[], env: NodeJS.ProcessEnv): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: ROOT, env, stdio: 'inherit', windowsHide: true });
    child.on('error', reject);
    child.on('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${path.basename(command)} ${args.join(' ')} exited ${code}`));
    });
  });
}

function startNext(port: number, env: NodeJS.ProcessEnv): ChildProcess {
  const nextBin = path.join(ROOT, 'node_modules', 'next', 'dist', 'bin', 'next');
  return spawn(process.execPath, [nextBin, 'start', '-H', '127.0.0.1', '-p', String(port)], {
    cwd: ROOT,
    env,
    stdio: 'inherit',
    windowsHide: true,
  });
}

async function waitForHttp(port: number): Promise<void> {
  const deadline = Date.now() + 60_000;
  let last = 'not started';
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/calculators`, {
        headers: { host: `${HOSTNAME}:${port}` },
      });
      if (response.status < 500) return;
      last = `status ${response.status}`;
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  throw new Error(`next start did not answer: ${last}`);
}

type Cdp = {
  send: (method: string, params?: Record<string, unknown>) => Promise<Record<string, unknown>>;
  close: () => void;
};

async function waitForDevtoolsPage(
  debugPort: number,
  browser: ChildProcess,
  timeoutMs = 45_000,
): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  let delay = 100;
  let last = 'Chrome DevTools has not answered yet';
  while (Date.now() < deadline) {
    if (browser.exitCode != null) {
      throw new Error(`Chrome exited before DevTools was ready (code ${browser.exitCode}): ${last}`);
    }
    try {
      const versionResponse = await fetch(`http://127.0.0.1:${debugPort}/json/version`);
      if (versionResponse.ok) {
        const listResponse = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
        const targets = (await listResponse.json()) as Array<{
          type?: string;
          webSocketDebuggerUrl?: string;
        }>;
        const page =
          targets.find((item) => item.type === 'page' && item.webSocketDebuggerUrl) ||
          targets.find((item) => Boolean(item.webSocketDebuggerUrl));
        if (page?.webSocketDebuggerUrl) return page.webSocketDebuggerUrl;
        last = `DevTools listed ${targets.length} targets without a page websocket`;
      } else {
        last = `DevTools /json/version status ${versionResponse.status}`;
      }
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
    }
    await new Promise((resolve) => setTimeout(resolve, delay));
    delay = Math.min(Math.round(delay * 1.6), 1_000);
  }
  throw new Error(`Chrome DevTools page was not available: ${last}`);
}

async function connectPage(debugPort: number, browser: ChildProcess, chromeStderr = ''): Promise<Cdp> {
  try {
    return await connectPageSocket(debugPort, browser);
  } catch (error) {
    const detail = chromeStderr.trim() ? ` :: ${chromeStderr.trim().slice(-800)}` : '';
    throw new Error(`${error instanceof Error ? error.message : String(error)}${detail}`);
  }
}

async function connectPageSocket(debugPort: number, browser: ChildProcess): Promise<Cdp> {
  const target = await waitForDevtoolsPage(debugPort, browser);
  const ws = new WebSocket(target);
  await new Promise<void>((resolve, reject) => {
    ws.addEventListener('open', () => resolve());
    ws.addEventListener('error', () => reject(new Error('Chrome DevTools socket failed')));
  });
  let seq = 0;
  const pending = new Map<number, { resolve: (value: Record<string, unknown>) => void; reject: (error: Error) => void }>();
  ws.addEventListener('message', (event) => {
    const raw = typeof event.data === 'string' ? event.data : Buffer.isBuffer(event.data) ? event.data.toString('utf8') : '';
    if (!raw.includes('"id"') || raw.length > 2_000_000) return;
    let message: { id?: number; result?: Record<string, unknown>; error?: { message?: string } };
    try {
      message = JSON.parse(raw) as { id?: number; result?: Record<string, unknown>; error?: { message?: string } };
    } catch {
      return;
    }
    if (!message.id || !pending.has(message.id)) return;
    const waiter = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) waiter?.reject(new Error(message.error.message || 'cdp error'));
    else waiter?.resolve(message.result || {});
  });
  return {
    send: (method, params = {}) =>
      new Promise((resolve, reject) => {
        const id = ++seq;
        pending.set(id, { resolve, reject });
        ws.send(JSON.stringify({ id, method, params }));
      }),
    close: () => ws.close(),
  };
}

async function evaluate(cdp: Cdp, expression: string): Promise<unknown> {
  const result = (await cdp.send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
  })) as { result?: { value?: unknown; description?: string }; exceptionDetails?: { text?: string } };
  if (result.exceptionDetails) {
    const details = result.exceptionDetails as { text?: string; exception?: { description?: string } };
    throw new Error(details.exception?.description || details.text || 'page script failed');
  }
  return result.result?.value;
}

async function waitFor(cdp: Cdp, expression: string, timeoutMs = 40_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ready = await evaluate(cdp, `Boolean(${expression})`);
    if (ready) return;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  const where = await evaluate(
    cdp,
    'location.href + " | " + document.title + " | " + (document.body ? document.body.innerText.slice(0, 240) : "")',
  );
  throw new Error(`page was not ready: ${expression} :: ${String(where)}`);
}

test(
  'production replay batches reach a local PostHog and contain no private values',
  { timeout: 12 * 60 * 1000 },
  async () => {
    const free = diskFree();
    assert.ok(free >= DISK_FLOOR, `C: free ${free} is below 15 GiB`);
    console.log(`DISK_FREE_BEFORE ${free}`);
    const chrome = chromePath();
    const reusePort = process.env.REPLAY_SKIP_BUILD === '1' ? bakedPosthogPort() : null;
    const fake = await startFakePosthog(reusePort ?? 0);
    const nodeHome = 'C:\\Users\\makei\\AppData\\Local\\node-v22.23.2';
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PATH: `${nodeHome};${process.env.PATH || ''}`,
      VERCEL_ENV: 'production',
      NEXT_PUBLIC_VERCEL_ENV: 'production',
      NEXT_PUBLIC_POSTHOG_KEY: TOKEN,
      NEXT_PUBLIC_POSTHOG_HOST: `http://${HOSTNAME}:${fake.port}`,
    };
    delete env.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN;
    delete env.NEXT_PUBLIC_POSTHOG_ACTIVATION;
    delete env.NEXT_PUBLIC_POSTHOG_PRIVACY_SIGNALS;
    const nextBin = path.join(ROOT, 'node_modules', 'next', 'dist', 'bin', 'next');
    const bundleReady = clientBundleContains(TOKEN) && clientBundleContains(HOSTNAME);
    if (process.env.REPLAY_SKIP_BUILD === '1' && bundleReady) {
      console.log('REPLAY_STEP skip-build');
    } else {
      rmSync(path.join(ROOT, '.next'), { recursive: true, force: true });
      await run(process.execPath, [nextBin, 'build'], env);
      assert.equal(clientBundleContains(TOKEN), true, 'production bundle is missing the dummy PostHog key');
      assert.equal(clientBundleContains(HOSTNAME), true, 'production bundle is missing the fake PostHog host');
    }

    const appPort = await new Promise<number>((resolve, reject) => {
      const probe = net.createServer();
      probe.once('error', reject);
      probe.listen(0, '127.0.0.1', () => {
        const address = probe.address();
        probe.close(() => {
          if (!address || typeof address === 'string') reject(new Error('no app port'));
          else resolve(address.port);
        });
      });
    });
    const app = startNext(appPort, env);
    const debugPort = await new Promise<number>((resolve, reject) => {
      const probe = net.createServer();
      probe.once('error', reject);
      probe.listen(0, '127.0.0.1', () => {
        const address = probe.address();
        probe.close(() => {
          if (!address || typeof address === 'string') reject(new Error('no debug port'));
          else resolve(address.port);
        });
      });
    });
    const userData = path.join(os.tmpdir(), `lender-replay-${process.pid}`);
    const chromeArgs = [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--disable-sync',
      '--disable-blink-features=AutomationControlled',
      `--user-agent=${CHROME_UA}`,
      `--user-data-dir=${userData}`,
      `--remote-debugging-port=${debugPort}`,
      '--remote-debugging-address=127.0.0.1',
      `--host-resolver-rules=MAP ${HOSTNAME} 127.0.0.1`,
    ];
    if (process.platform !== 'win32') {
      chromeArgs.push('--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage');
    }
    chromeArgs.push('about:blank');
    const browser = spawn(chrome, chromeArgs, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    let chromeStderr = '';
    browser.stderr?.on('data', (chunk: Buffer | string) => {
      chromeStderr = `${chromeStderr}${String(chunk)}`.slice(-4_000);
    });
    let cdp: Cdp | null = null;
    const stop = async () => {
      cdp?.close();
      browser.kill();
      app.kill();
      await fake.close();
    };
    try {
      await waitForHttp(appPort);
      cdp = await connectPage(debugPort, browser, chromeStderr);
      await cdp.send('Page.enable');
      await cdp.send('Emulation.setUserAgentOverride', {
        userAgent: CHROME_UA,
        platform: 'Win32',
        userAgentMetadata: {
          brands: [
            { brand: 'Chromium', version: '131' },
            { brand: 'Google Chrome', version: '131' },
            { brand: 'Not_A Brand', version: '24' },
          ],
          fullVersionList: [
            { brand: 'Chromium', version: '131.0.0.0' },
            { brand: 'Google Chrome', version: '131.0.0.0' },
            { brand: 'Not_A Brand', version: '24.0.0.0' },
          ],
          fullVersion: '131.0.0.0',
          platform: 'Windows',
          platformVersion: '15.0.0',
          architecture: 'x86',
          model: '',
          mobile: false,
          bitness: '64',
          wow64: false,
        },
      });
      await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
        source: `
          window.POSTHOG_DEBUG = true;
          window.__phLogs = [];
          for (const level of ['log', 'info', 'warn', 'error']) {
            const orig = console[level].bind(console);
            console[level] = function () {
              try { window.__phLogs.push(level + ' ' + Array.from(arguments).map((part) => String(part)).join(' ').slice(0, 240)); } catch (e) {}
              if (window.__phLogs.length > 40) window.__phLogs.shift();
              return orig.apply(console, arguments);
            };
          }
          const desktopUa = ${JSON.stringify(CHROME_UA)};
          const uaData = {
            brands: [
              { brand: 'Chromium', version: '131' },
              { brand: 'Google Chrome', version: '131' },
              { brand: 'Not_A Brand', version: '24' },
            ],
            mobile: false,
            platform: 'Windows',
            toJSON() { return { brands: this.brands, mobile: this.mobile, platform: this.platform }; },
            getHighEntropyValues() {
              return Promise.resolve({
                brands: this.brands,
                mobile: false,
                platform: 'Windows',
                architecture: 'x86',
                bitness: '64',
                model: '',
                platformVersion: '15.0.0',
                uaFullVersion: '131.0.0.0',
              });
            },
          };
          try { Object.defineProperty(navigator, 'userAgent', { configurable: true, get: () => desktopUa }); } catch (e) {}
          try { Object.defineProperty(navigator, 'userAgentData', { configurable: true, get: () => uaData }); } catch (e) {}
          try { Object.defineProperty(navigator, 'webdriver', { configurable: true, get: () => false }); } catch (e) {}
          try { Object.defineProperty(navigator, 'doNotTrack', { configurable: true, get: () => null }); } catch (e) {}
          try { Object.defineProperty(navigator, 'globalPrivacyControl', { configurable: true, get: () => false }); } catch (e) {}
          let replayStored = null;
          try { replayStored = sessionStorage.getItem('lthReplaySent'); } catch (e) {}
          window.__replaySent = replayStored ? Number(replayStored) : 0;
          const replayCount = () => {
            window.__replaySent += 1;
            try { sessionStorage.setItem('lthReplaySent', String(window.__replaySent)); } catch (e) {}
          };
          const replayBatchPort = ${JSON.stringify(`:${fake.port}/`)};
          const replayBatchPost = (url, method) => String(method || 'GET').toUpperCase() === 'POST' && String(url || '').includes(replayBatchPort);
          const payloadHasSnapshot = async (data) => {
            try {
              if (data == null) return false;
              if (typeof data === 'string') return data.includes('$snapshot');
              let buf = null;
              if (typeof Blob !== 'undefined' && data instanceof Blob) buf = new Uint8Array(await data.arrayBuffer());
              else if (data instanceof ArrayBuffer) buf = new Uint8Array(data);
              else if (ArrayBuffer.isView(data)) buf = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
              else return String(data).includes('$snapshot');
              if (buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b && typeof DecompressionStream === 'function') {
                const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'));
                const text = await new Response(stream).text();
                return text.includes('$snapshot');
              }
              return new TextDecoder().decode(buf).includes('$snapshot');
            } catch (e) {
              return false;
            }
          };
          const origFetch = window.fetch.bind(window);
          window.fetch = function (input, init) {
            let tracked = false;
            let body = init && init.body;
            try {
              const url = typeof input === 'string' ? input : (input && input.url) || '';
              const method = (init && init.method) || (input && input.method) || 'GET';
              tracked = replayBatchPost(url, method);
            } catch (e) {}
            const pending = origFetch(input, init);
            if (!tracked) return pending;
            return Promise.resolve(pending).then(async (response) => {
              try {
                if (body == null && input && typeof input.clone === 'function') {
                  body = await input.clone().arrayBuffer();
                }
                if (await payloadHasSnapshot(body)) replayCount();
              } catch (e) {}
              return response;
            });
          };
          const OrigXHR = window.XMLHttpRequest;
          window.XMLHttpRequest = function () {
            const xhr = new OrigXHR();
            const origOpen = xhr.open;
            const origSend = xhr.send;
            let track = false;
            xhr.open = function (method, url) {
              try { track = replayBatchPost(url, method); } catch (e) { track = false; }
              return origOpen.apply(xhr, arguments);
            };
            xhr.send = function (data) {
              if (track) {
                xhr.addEventListener('load', function () {
                  payloadHasSnapshot(data).then(function (ok) { if (ok) replayCount(); });
                });
              }
              return origSend.apply(xhr, arguments);
            };
            return xhr;
          };
          if (navigator.sendBeacon) {
            const origBeacon = navigator.sendBeacon.bind(navigator);
            navigator.sendBeacon = function (url, data) {
              const queued = origBeacon.call(navigator, url, data);
              try {
                if (queued && String(url || '').includes(replayBatchPort)) {
                  payloadHasSnapshot(data).then(function (ok) { if (ok) replayCount(); });
                }
              } catch (e) {}
              return queued;
            };
          }
        `,
      });
      const origin = `http://${HOSTNAME}:${appPort}`;
      const journeyRows: Array<{ name: string; sent: number; received: number; markers: string[] }> = [];
      let journeySent = 0;
      let journeyPosts = 0;
      const snapshotBatchCount = () => fake.posts.filter((post) => payloadHasSnapshot(post.text)).length;
      const waitForReplayBatches = async (minimum: number, timeoutMs: number) => {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline && snapshotBatchCount() < minimum) {
          try {
            await evaluate(
              cdp!,
              `(() => {
                const target = document.querySelector('button, a, [role=slider], input') || document.body;
                target.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 24, clientY: 24 }));
                target.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 24, clientY: 24 }));
                return true;
              })()`,
            );
          } catch {
            /* The page may be navigating. The next poll retries. */
          }
          await new Promise((resolve) => setTimeout(resolve, 500));
        }
        return snapshotBatchCount();
      };
      const noteJourney = async (name: string, markers: string[]) => {
        await new Promise((resolve) => setTimeout(resolve, 2500));
        const sentNow = Number(await evaluate(cdp!, 'window.__replaySent || 0')) || 0;
        const slice = fake.posts.slice(journeyPosts);
        const hay = slice.map((post) => decompressedReplayText(post.text)).join('\n');
        const markersFound = markers.filter((value) => exactRecordedValue(hay, value));
        const sent = sentNow - journeySent;
        const received = slice.filter((post) => payloadHasSnapshot(post.text)).length;
        journeyRows.push({ name, sent, received, markers: markersFound });
        console.log(`REPLAY_TABLE ${name} sent=${sent} received=${received} markers=${markersFound.length}${markersFound.length ? ` ${markersFound.join(',')}` : ''}`);
        journeySent = sentNow;
        journeyPosts = fake.posts.length;
      };
      // DTI is embedded on the calculator hub. There is no /tools/dti route.
      console.log('REPLAY_STEP calculators');
      await cdp.send('Page.navigate', { url: `${origin}/calculators#dti` });
      try {
        await waitFor(cdp, 'document.querySelectorAll("[role=slider]").length >= 5', 20_000);
      } catch {
        await evaluate(
          cdp,
          `(() => {
            const article = [...document.querySelectorAll('article')].find((node) => (node.textContent || '').includes('DTI Analyzer'));
            const button = article && article.querySelector('button');
            if (button) button.click();
            return Boolean(button);
          })()`,
        );
        await waitFor(cdp, 'document.querySelectorAll("[role=slider]").length >= 5');
      }
      let sliderChanges = 0;
      for (let slider = 0; slider < 5; slider += 1) {
        await evaluate(cdp, `document.querySelectorAll('[role=slider]')[${slider}].focus()`);
        for (let step = 0; step < 4; step += 1) {
          await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 });
          await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 });
          sliderChanges += 1;
        }
      }
      assert.ok(sliderChanges >= 15, `slider changes ${sliderChanges}`);
      const dtiValues = (await evaluate(
        cdp,
        `(() => {
          const texts = [...document.querySelectorAll('[data-ph-mask]')].map((node) => (node.textContent || '').trim()).filter((text) => /\\d/.test(text));
          const meter = document.querySelector('[role=meter]');
          return {
            texts,
            now: meter ? meter.getAttribute('aria-valuenow') : '',
            text: meter ? meter.getAttribute('aria-valuetext') : '',
            label: meter ? meter.getAttribute('aria-label') : '',
            sliders: [...document.querySelectorAll('[role=slider]')].map((node) => node.getAttribute('aria-valuenow') || ''),
          };
        })()`,
      )) as { texts: string[]; now: string; text: string; label: string; sliders: string[] };
      assert.equal(dtiValues.label, 'Debt-to-income result');
      assert.match(dtiValues.text, /Excellent|Good|Moderate|High Risk/);
      console.log(`REPLAY_STEP dti-sliders ${sliderChanges}`);
      const dtiExact = [...dtiValues.texts, dtiValues.now, dtiValues.text, ...dtiValues.sliders].filter(
        (value, index, all) => Boolean(value) && all.indexOf(value) === index,
      );
      const dtiFlushDeadline = Date.now() + 15_000;
      while (Date.now() < dtiFlushDeadline && !fake.posts.some((post) => payloadHasSnapshot(post.text))) {
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      await noteJourney('calculators-dti', dtiExact);
      const dtiReplayBatches = journeyRows.find((row) => row.name === 'calculators-dti')?.received || 0;
      assert.ok(dtiReplayBatches >= 1, `calculators#dti produced ${dtiReplayBatches} replay batches`);

      console.log('REPLAY_STEP ask');
      await cdp.send('Page.navigate', { url: `${origin}/ask?q=${encodeURIComponent(SEARCH_A)}` });
      await waitFor(cdp, 'document.querySelector("[data-searched-name]")', 60_000);
      const secondSearch = `${SEARCH_B} originations in Florida`;
      await cdp.send('Page.navigate', { url: `${origin}/ask?q=${encodeURIComponent(secondSearch)}` });
      await waitFor(cdp, 'document.querySelector("[data-specialist-event=\\"refine\\"]")', 60_000);
      const beforeRefine = String(await evaluate(cdp, 'location.href'));
      await evaluate(cdp, 'document.querySelector("[data-specialist-event=\\"refine\\"]").click()');
      await waitFor(cdp, `location.href !== ${JSON.stringify(beforeRefine)}`);
      await noteJourney('ask', [SEARCH_A, SEARCH_B]);

      console.log('REPLAY_STEP home-auth');
      await cdp.send('Page.navigate', {
        url: `${origin}/?code=${encodeURIComponent(AUTH_CODE)}&email=${encodeURIComponent(AUTH_EMAIL)}`,
      });
      await waitFor(cdp, 'document.querySelector(\'a[href="#states"]\')');
      await evaluate(cdp, 'document.querySelector(\'a[href="#states"]\').click()');
      await waitFor(cdp, 'location.hash === "#states"');
      await noteJourney('home-auth', [AUTH_CODE, AUTH_EMAIL]);

      console.log('REPLAY_STEP my-lending');
      await evaluate(cdp, `localStorage.setItem('lth:my-lending:v1', ${JSON.stringify(JSON.stringify(workspace()))})`);
      await cdp.send('Page.navigate', { url: `${origin}/my-lending` });
      await waitFor(cdp, 'document.querySelector("#plan-notes")');
      const lenderShown = await evaluate(
        cdp,
        `(() => {
          const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
          const label = document.querySelector('#plan-label');
          set.call(label, ${JSON.stringify(PLAN_LABEL)});
          label.dispatchEvent(new Event('input', { bubbles: true }));
          const notes = document.querySelector('#plan-notes');
          const noteSet = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
          noteSet.call(notes, ${JSON.stringify(`${PLAN_NOTE} ${AUTH_EMAIL}`)});
          notes.dispatchEvent(new Event('input', { bubbles: true }));
          return document.body.innerText.includes(${JSON.stringify(LENDER_NAME)});
        })()`,
      );
      assert.equal(lenderShown, true, 'saved lender name was not on the page');
      await noteJourney('my-lending', [PLAN_LABEL, PLAN_NOTE, LENDER_NAME, LENDER_SLUG, AUTH_EMAIL]);

      console.log('REPLAY_STEP loan-estimate');
      await cdp.send('Page.navigate', { url: `${origin}/tools/loan-estimate-analyzer` });
      await waitFor(cdp, 'document.querySelector("#le-loan") && document.querySelector(\'button[type="submit"]\')');
      await evaluate(
        cdp,
        `(() => {
          const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
          const fill = (id, value) => {
            const input = document.getElementById(id);
            set.call(input, value);
            input.dispatchEvent(new Event('input', { bubbles: true }));
          };
          fill('le-loan', ${JSON.stringify(LOAN_AMOUNT)});
          fill('le-rate', ${JSON.stringify(LOAN_RATE)});
          fill('le-orig', ${JSON.stringify(LOAN_ORIGINATION)});
          fill('le-points', '0');
          fill('le-credits', '0');
          document.querySelector('button[type="submit"]').click();
          return document.getElementById('le-loan').value;
        })()`,
      );
      await noteJourney('loan-estimate', [LOAN_AMOUNT, LOAN_RATE, LOAN_ORIGINATION]);

      await waitForReplayBatches(3, 45_000);
      const deadline = Date.now() + 8_000;
      let stable = 0;
      let lastSent = -1;
      let sent = 0;
      while (Date.now() < deadline && stable < 4) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        sent = Number(await evaluate(cdp, 'window.__replaySent || 0')) || 0;
        const receivedNow = snapshotBatchCount();
        if (sent === receivedNow && sent === lastSent && receivedNow >= 3) stable += 1;
        else stable = 0;
        lastSent = sent;
      }
      sent = Number(await evaluate(cdp, 'window.__replaySent || 0')) || 0;
      const diag = await evaluate(
        cdp,
        `JSON.stringify({
          webdriver: navigator.webdriver,
          ua: navigator.userAgent,
          brands: navigator.userAgentData && navigator.userAgentData.brands ? navigator.userAgentData.brands.map((brand) => brand.brand).join(',') : '',
          dnt: navigator.doNotTrack,
          gpc: navigator.globalPrivacyControl === true,
          host: location.hostname,
          ph: typeof window.posthog,
          api: window.posthog && window.posthog.config ? window.posthog.config.api_host : '',
          token: window.posthog && window.posthog.config && window.posthog.config.token ? 'set' : 'missing',
          store: Object.keys(localStorage).filter((key) => key.toLowerCase().includes('posthog') || key.includes('ph_')),
          logs: (window.__phLogs || []).slice(-12)
        })`,
      );
      console.log(`REPLAY_DIAG ${String(diag)}`);
      console.log(`REPLAY_HITS ${fake.hits.slice(0, 12).join(' | ')}`);

      const replay = fake.posts.filter((post) => payloadHasSnapshot(post.text));
      const invalid = replay.filter((post) => !post.valid);
      const heatmapPosts = fake.posts.filter((post) => payloadHasHeatmap(post.text));
      const haystack = fake.posts.map((post) => decompressedReplayText(post.text)).join('\n');
      const secrets = [...MARKERS, ...dtiExact, LOAN_AMOUNT, LOAN_RATE, LOAN_ORIGINATION].filter(
        (value, index, all) => Boolean(value) && all.indexOf(value) === index,
      );
      const found = secrets.filter((value) => exactRecordedValue(haystack, value));
      const received = replay.length;
      const httpPosts = fake.posts.length;
      console.log(`REPLAY_BATCHES_SENT ${sent}`);
      console.log(`REPLAY_BATCHES_RECEIVED ${received}`);
      console.log(`REPLAY_SNAPSHOT_BATCHES ${replay.length}`);
      console.log(`REPLAY_HTTP_POSTS_RECEIVED ${httpPosts}`);
      console.log(`REPLAY_HEATMAP_POSTS ${heatmapPosts.length}`);
      console.log(`REPLAY_VALUES_FOUND ${found.length}`);
      for (const row of journeyRows) {
        console.log(`REPLAY_TABLE ${row.name} | sent ${row.sent} | received ${row.received} | markers ${row.markers.length}`);
      }
      console.log(`REPLAY_TABLE total | sent ${sent} | received ${received} | markers ${found.length}`);
      if (found.length) {
        console.log(`REPLAY_VALUES ${found.join(',')}`);
        for (const value of found) {
          for (const context of privateValueContexts(haystack, value)) {
            console.log(`REPLAY_CONTEXT ${value} ${JSON.stringify(context)}`);
          }
        }
      }
      assert.ok(replay.length >= 3, `needed at least 3 replay batches, got ${replay.length} from ${httpPosts} posts`);
      assert.equal(invalid.length, 0, 'a replay batch did not parse');
      assert.ok(sent >= 3, `client sent ${sent} replay batches`);
      assert.equal(sent, received, `sent ${sent} did not match received ${received}`);
      assert.equal(
        heatmapPosts.every((post) => !heatmapQueryLeak(post.text)),
        true,
        'a heatmap event carried ?q, ?code, or ?email',
      );
      assert.deepEqual(found, []);
    } catch (error) {
      console.log(`REPLAY_HITS_ON_FAIL ${fake.hits.slice(0, 20).join(' | ')}`);
      console.log(`REPLAY_POSTS_ON_FAIL ${fake.posts.length}`);
      if (chromeStderr.trim()) console.log(`REPLAY_CHROME_STDERR ${chromeStderr.trim().slice(-800)}`);
      throw error;
    } finally {
      await stop();
      try {
        rmSync(userData, { recursive: true, force: true });
      } catch {
        /* Chrome may still be releasing the profile. The task cleanup removes it. */
      }
    }
  },
);

function workspace(): unknown {
  return {
    version: 3,
    activePlanId: 'plan-replay',
    owner: 'guest',
    plans: [
      {
        id: 'plan-replay',
        label: 'Starter plan',
        loanFocus: ['purchase'],
        location: { zip: '33101', state: 'FL' },
        notes: '',
        status: 'active',
        createdAt: '2026-12-31T00:00:00.000Z',
        updatedAt: '2026-12-31T00:00:00.000Z',
        savedLenderIds: ['lender-replay'],
        calculatorSnapshots: [],
        savedLoanEstimates: [],
        savedLeComparisons: [],
      },
    ],
    savedLenders: [
      {
        id: 'lender-replay',
        planId: 'plan-replay',
        lenderSlug: LENDER_SLUG,
        lenderName: `${LENDER_NAME} Mortgage`,
        profilePath: `/lenders/${LENDER_SLUG}`,
        status: 'researching',
        notes: '',
        savedAt: '2026-12-31T00:00:00.000Z',
        updatedAt: '2026-12-31T00:00:00.000Z',
      },
    ],
  };
}



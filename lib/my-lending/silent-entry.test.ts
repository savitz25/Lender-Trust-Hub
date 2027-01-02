import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  accountHeaderModel,
  ASK_SIGN_IN_HREF,
  BEGIN_PATH,
  decideSilentEntry,
  headerAccountSurface,
  HEADER_DESKTOP_MIN_PX,
  SILENT_ENTRY_COOKIE,
  WORKSPACE_PATH,
} from './silent-entry.ts';

const ON = { silentFlag: 'true', handoffFlag: 'true', hasLocalSession: false, attempted: false, handoffError: false };

test('an existing Ask-ready visitor with no Lender session starts the existing begin flow', () => {
  assert.equal(decideSilentEntry(ON), 'begin');
  assert.equal(BEGIN_PATH, '/api/specialist-identity/begin?return=ask');
  assert.equal(WORKSPACE_PATH.includes('create-password'), false);
});

test('no Ask session stays signed out and points at the central Ask sign-in return', () => {
  assert.equal(decideSilentEntry({ ...ON, attempted: true }), 'signed-out');
  assert.equal(ASK_SIGN_IN_HREF.startsWith('https://www.asktrusthub.com/my/sign-in?next='), true);
  assert.equal(decodeURIComponent(ASK_SIGN_IN_HREF.split('next=')[1] ?? ''), '/my/specialist-continue?hub=lender');
});

test('an existing Lender session is not replaced, including a conflicting Ask identity', () => {
  assert.equal(decideSilentEntry({ ...ON, hasLocalSession: true }), 'workspace');
  assert.equal(decideSilentEntry({ ...ON, hasLocalSession: true, attempted: true }), 'workspace');
});

test('first-time and returning consumers', () => {
  assert.equal(decideSilentEntry(ON), 'begin');
  assert.equal(decideSilentEntry({ ...ON, hasLocalSession: true }), 'workspace');
});

test('a failed or already attempted handoff does not redirect again', () => {
  assert.equal(decideSilentEntry({ ...ON, handoffError: true }), 'signed-out');
  assert.equal(decideSilentEntry({ ...ON, attempted: true, handoffError: true }), 'signed-out');
});

test('silent entry stays off unless both flags are exactly true', () => {
  for (const silentFlag of [undefined, '', 'TRUE', '1', 'false']) {
    assert.equal(decideSilentEntry({ ...ON, silentFlag }), 'signed-out');
  }
  assert.equal(decideSilentEntry({ ...ON, handoffFlag: undefined }), 'signed-out');
  assert.equal(decideSilentEntry({ ...ON, handoffFlag: 'false' }), 'signed-out');
});

test('the account header shows initials when signed in and Sign in when signed out', () => {
  assert.deepEqual(accountHeaderModel({}), { signedIn: false, label: 'Sign in' });
  assert.deepEqual(accountHeaderModel({ name: 'Ada Lovelace' }), {
    signedIn: true,
    initials: 'AL',
    label: 'Ada Lovelace',
  });
  const emailOnly = accountHeaderModel({ email: 'ada@example.com' });
  assert.equal(emailOnly.signedIn, true);
  if (emailOnly.signedIn) assert.equal(emailOnly.initials, 'AD');
  const present = accountHeaderModel({ present: true });
  assert.equal(present.signedIn, true);
  if (present.signedIn) assert.equal(present.initials, 'ME');
});

test('393px uses the mobile header surface and desktop uses the wide surface', () => {
  assert.equal(headerAccountSurface(393), 'mobile');
  assert.equal(headerAccountSurface(HEADER_DESKTOP_MIN_PX - 1), 'mobile');
  assert.equal(headerAccountSurface(HEADER_DESKTOP_MIN_PX), 'desktop');
  assert.equal(headerAccountSurface(1280), 'desktop');
});

test('My Lending starts silent entry without touching nonce, origin, or revoke', () => {
  const page = readFileSync(new URL('../../app/my-lending/page.tsx', import.meta.url), 'utf8');
  const route = readFileSync(new URL('../../app/api/specialist-identity/silent-entry/route.ts', import.meta.url), 'utf8');
  const handoff = readFileSync(new URL('./linking/specialist-identity-handoff.ts', import.meta.url), 'utf8');
  const revoke = readFileSync(new URL('../../app/api/specialist-identity/revoke/route.ts', import.meta.url), 'utf8');
  const header = readFileSync(new URL('../../components/Navbar.tsx', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../../app/globals.css', import.meta.url), 'utf8');
  const middleware = readFileSync(new URL('../../middleware.ts', import.meta.url), 'utf8');
  const errorPage = readFileSync(new URL('../../app/my-lending/handoff-error/page.tsx', import.meta.url), 'utf8');

  assert.equal(page.includes('decideSilentEntry'), true);
  assert.equal(page.includes('SILENT_ENTRY_PATH'), true);
  assert.equal(page.includes('create-password'), false);
  assert.equal(route.includes('BEGIN_PATH'), true);
  assert.equal(route.includes('SILENT_ENTRY_COOKIE'), true);
  assert.equal(route.includes('__Host-lth-handoff-nonce'), false);
  assert.equal(route.includes('timingSafeEqual'), false);
  assert.equal(handoff.includes('timingSafeEqual'), true);
  assert.equal(handoff.includes('handoffNonceHash'), true);
  assert.equal(handoff.includes('cookie_mismatch'), true);
  assert.equal(handoff.includes('LENDER_SPECIALIST_HANDOFF_ENABLED'), true);
  assert.equal(handoff.includes('allowedArriveOrigin'), true);
  assert.equal(revoke.includes('executeSpecialistRevocationFromRequest'), true);
  assert.equal(revoke.includes('clearAuthCookies'), true);
  assert.equal(header.includes('AccountHeaderState'), true);
  assert.equal(header.includes('th-header-actions'), true);
  assert.equal(header.includes('th-header-mobile-actions'), true);
  assert.equal(header.includes('th-drawer'), true);
  assert.equal(errorPage.includes('redirect('), false);
  assert.equal(errorPage.includes('silent-entry'), false);
  assert.match(css, /@media \(min-width: 1024px\) \{\s*\.th-header-actions \{\s*display: flex;/);
  const guard = matcherFrom(middleware);
  assert.equal(guard.test('/api/specialist-identity/silent-entry'), false);
  assert.equal(guard.test('/api/specialist-identity/begin'), false);
  assert.equal(guard.test('/api/specialist-identity/revoke'), false);
  assert.equal(guard.test('/my-lending'), true);
});

function matcherFrom(source: string): RegExp {
  const match = source.match(/matcher:\s*\[[\s\S]*?'((?:\\'|[^'])*)'/);
  if (!match?.[1]) throw new Error('middleware matcher missing');
  return new RegExp(`^${match[1].replace(/\\(.)/g, '$1')}$`);
}

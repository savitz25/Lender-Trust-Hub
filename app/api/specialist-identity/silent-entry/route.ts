import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';

import { readLocalHubUser } from '@/lib/my-lending/local-session';
import {
  BEGIN_PATH,
  decideSilentEntry,
  SILENT_ENTRY_COOKIE,
  silentEntryCookieOptions,
  WORKSPACE_PATH,
} from '@/lib/my-lending/silent-entry';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const NO_STORE = {
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Robots-Tag': 'noindex',
};

/** One shot at the existing begin handoff. Does not set the nonce cookie. */
export async function GET(request: Request) {
  const jar = await cookies();
  const session = await readLocalHubUser();
  const decision = decideSilentEntry({
    silentFlag: process.env.LENDER_ASK_SILENT_ENTRY_ENABLED,
    handoffFlag: process.env.LENDER_SPECIALIST_HANDOFF_ENABLED,
    hasLocalSession: Boolean(session),
    attempted: jar.get(SILENT_ENTRY_COOKIE)?.value === '1',
    handoffError: false,
  });
  const origin = new URL(request.url).origin;
  if (decision !== 'begin') {
    const stay = NextResponse.redirect(new URL(WORKSPACE_PATH, origin), 303);
    for (const [key, value] of Object.entries(NO_STORE)) stay.headers.set(key, value);
    return stay;
  }
  const response = NextResponse.redirect(new URL(BEGIN_PATH, origin), 303);
  response.cookies.set(SILENT_ENTRY_COOKIE, '1', silentEntryCookieOptions());
  for (const [key, value] of Object.entries(NO_STORE)) response.headers.set(key, value);
  return response;
}

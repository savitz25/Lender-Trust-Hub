/**
 * Silent Ask entry for My Lending.
 * Starts the existing specialist begin handoff only. It does not mint a
 * session, set the nonce cookie, or replace the handoff flag.
 */

export const SILENT_ENTRY_ENV = 'LENDER_ASK_SILENT_ENTRY_ENABLED';
export const HANDOFF_ENV = 'LENDER_SPECIALIST_HANDOFF_ENABLED';
export const SILENT_ENTRY_COOKIE = 'lth-silent-entry';
export const SILENT_ENTRY_PATH = '/api/specialist-identity/silent-entry';
export const BEGIN_PATH = '/api/specialist-identity/begin?return=ask';
export const WORKSPACE_PATH = '/my-lending';
export const HUB_LABEL = 'My Lending';
export const HEADER_DESKTOP_MIN_PX = 1024;
export const ASK_SIGN_IN_HREF =
  'https://www.asktrusthub.com/my/sign-in?next=%2Fmy%2Fspecialist-continue%3Fhub%3Dlender';

export type SilentEntryDecision = 'begin' | 'workspace' | 'signed-out';

export function exactTrue(value: string | undefined): boolean {
  return value === 'true';
}

/**
 * Begin only when both flags are exactly true, this browser has no Lender
 * session, and this attempt has not already returned.
 * An existing local session always wins so a second Ask identity cannot replace it.
 */
export function decideSilentEntry(input: {
  silentFlag: string | undefined;
  handoffFlag: string | undefined;
  hasLocalSession: boolean;
  attempted: boolean;
  handoffError: boolean;
}): SilentEntryDecision {
  if (input.hasLocalSession) return 'workspace';
  if (!exactTrue(input.silentFlag) || !exactTrue(input.handoffFlag)) return 'signed-out';
  if (input.attempted || input.handoffError) return 'signed-out';
  return 'begin';
}

export function silentEntryCookieOptions(): {
  httpOnly: true;
  secure: true;
  sameSite: 'lax';
  path: '/';
  maxAge: number;
} {
  return { httpOnly: true, secure: true, sameSite: 'lax', path: '/', maxAge: 600 };
}

export function accountInitials(name: string | null | undefined, email: string | null | undefined): string | null {
  const named = (name ?? '').trim();
  if (named) {
    const letters = named
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0] ?? '')
      .join('')
      .toUpperCase();
    return letters.length > 0 ? letters : null;
  }
  const local = (email ?? '').split('@')[0]?.replace(/[^A-Za-z0-9]/g, '') ?? '';
  if (!local) return null;
  return local.slice(0, 2).toUpperCase();
}

export function accountHeaderModel(input: {
  name?: string | null;
  email?: string | null;
  present?: boolean;
}):
  | { signedIn: false; label: 'Sign in' }
  | { signedIn: true; initials: string; label: string } {
  const initials = accountInitials(input.name, input.email);
  if (!initials && !input.present) return { signedIn: false, label: 'Sign in' };
  const named = (input.name ?? '').trim();
  return {
    signedIn: true,
    initials: initials ?? 'ME',
    label: named || initials || 'Signed in',
  };
}

export function headerAccountSurface(viewportPx: number): 'mobile' | 'desktop' {
  return viewportPx >= HEADER_DESKTOP_MIN_PX ? 'desktop' : 'mobile';
}

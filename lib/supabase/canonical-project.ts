/**
 * Canonical Lender Trust Hub Supabase project.
 * Production service-role clients must target hidcrbexurginnuqgipx.
 * A future Lender QA project is admitted only outside production, and
 * only when an explicit server flag plus a 20-character project ref are set.
 */
export const CANONICAL_LENDER_SUPABASE_PROJECT_REF = 'hidcrbexurginnuqgipx';
export const CANONICAL_LENDER_SUPABASE_URL =
  `https://${CANONICAL_LENDER_SUPABASE_PROJECT_REF}.supabase.co`;

/** Server-only service-role admission for a future Lender QA project. Never a NEXT_PUBLIC flag. */
export const LENDER_QA_SUPABASE_APPROVAL_ENV = 'LENDER_QA_SUPABASE_APPROVED';
export const LENDER_QA_SUPABASE_PROJECT_REF_ENV = 'LENDER_QA_SUPABASE_PROJECT_REF';

const PROJECT_REF = /^[a-z0-9]{20}$/;

export function extractSupabaseProjectRef(url: string | undefined | null): string | null {
  if (!url?.trim()) return null;
  try {
    const host = new URL(url.trim()).hostname;
    const m = host.match(/^([a-z0-9]+)\.supabase\.co$/i);
    return m?.[1]?.toLowerCase() ?? null;
  } catch {
    return null;
  }
}

export function isCanonicalLenderSupabaseUrl(url: string | undefined | null): boolean {
  return extractSupabaseProjectRef(url) === CANONICAL_LENDER_SUPABASE_PROJECT_REF;
}

export function readLenderQaProjectRef(
  env: Record<string, string | undefined> = process.env,
): string | null {
  const ref = env[LENDER_QA_SUPABASE_PROJECT_REF_ENV]?.trim().toLowerCase();
  if (!ref || !PROJECT_REF.test(ref)) return null;
  if (ref === CANONICAL_LENDER_SUPABASE_PROJECT_REF) return null;
  return ref;
}

export function lenderQaSupabaseUrl(ref: string): string {
  return `https://${ref}.supabase.co`;
}

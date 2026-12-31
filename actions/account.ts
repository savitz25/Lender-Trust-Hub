'use server';

import { markAccountPlanRelease } from '@/lib/my-lending/account-plan-release.server';
import { countsFromWorkspace, type LendingAccountCounts } from '@/lib/my-lending/account-activity';
import { assertCallerId, callerOwnedRows, firstExportReadError } from '@/lib/my-lending/account-data';
import { cloudTableAbsent, cloudWriteDecision } from '@/lib/my-lending/account-upload';
import { createAdminClient } from '@/lib/supabase/admin';
import { createClientIfConfigured } from '@/lib/supabase/server';
import {
  deleteLinkedConsumerAccount,
  type LinkedDeletionAdmin,
} from '@/lib/my-lending/linking/linked-account-deletion';

type Denied = { ok: false; error: 'Sign in required' | 'account_mismatch' | 'export_read_failed' | 'delete_failed' };

async function boundSession(expectedAccountId?: string | null): Promise<{ ok: true; userId: string } | Denied> {
  const supabase = await createClientIfConfigured();
  if (!supabase) return { ok: false, error: 'Sign in required' };
  const { data } = await supabase.auth.getUser();
  let userId: string;
  try {
    userId = assertCallerId(data.user?.id ?? '');
  } catch {
    return { ok: false, error: 'Sign in required' };
  }
  const bound = cloudWriteDecision(userId, expectedAccountId);
  if (!bound.ok) {
    return { ok: false, error: bound.error === 'account_mismatch' ? 'account_mismatch' : 'Sign in required' };
  }
  return { ok: true, userId };
}

export async function exportLendingAccountAction(
  expectedAccountId?: string | null,
): Promise<
  | { ok: true; cloud: 'absent' | 'present'; exportedAt: string; workspace: unknown }
  | Denied
> {
  const session = await boundSession(expectedAccountId);
  if (!session.ok) return session;
  const supabase = await createClientIfConfigured();
  if (!supabase) return { ok: false, error: 'Sign in required' };

  const read = await supabase
    .from('my_lending_workspaces')
    .select('*')
    .eq('user_id', session.userId)
    .maybeSingle();

  if (read.error) {
    if (cloudTableAbsent(read.error)) {
      return { ok: true, cloud: 'absent', exportedAt: new Date().toISOString(), workspace: null };
    }
    if (firstExportReadError([{ label: 'workspace', error: read.error }])) {
      return { ok: false, error: 'export_read_failed' };
    }
  }

  const rows = callerOwnedRows(read.data ? [read.data] : [], session.userId);
  return {
    ok: true,
    cloud: 'present',
    exportedAt: new Date().toISOString(),
    workspace: rows[0] ?? null,
  };
}

export async function deleteLendingAccountAction(
  expectedAccountId?: string | null,
): Promise<{ ok: true; cloud: 'absent' | 'present' } | Denied> {
  const session = await boundSession(expectedAccountId);
  if (!session.ok) return session;
  const supabase = await createClientIfConfigured();
  if (!supabase) return { ok: false, error: 'Sign in required' };

  // Saved-row FKs on auth.users cascade. The specialist-identity FK does not:
  // consumer_identity_links.lender_user_id is ON DELETE RESTRICT and must stay
  // that way. deleteLinkedConsumerAccount tombstones the link before saved-row
  // delete and deleteUser. SQL drafts supabase/drafts/lender-ask-linking-*-NOT-APPLIED.sql
  // must be applied before this change is used against a database. This file
  // does not apply them.
  let admin;
  try {
    admin = createAdminClient();
  } catch {
    return { ok: false, error: 'delete_failed' };
  }
  try {
    await deleteLinkedConsumerAccount(
      admin as unknown as LinkedDeletionAdmin,
      session.userId,
      new Date().toISOString(),
    );
  } catch {
    return { ok: false, error: 'delete_failed' };
  }
  await supabase.auth.signOut();
  await markAccountPlanRelease();
  return { ok: true, cloud: 'present' };
}

export async function lendingAccountActivityAction(
  expectedAccountId?: string | null,
): Promise<{ ok: true; cloud: 'absent' | 'present'; counts: LendingAccountCounts | null } | Denied> {
  const session = await boundSession(expectedAccountId);
  if (!session.ok) return session;
  const supabase = await createClientIfConfigured();
  if (!supabase) return { ok: false, error: 'Sign in required' };

  const read = await supabase
    .from('my_lending_workspaces')
    .select('payload, user_id')
    .eq('user_id', session.userId)
    .maybeSingle();

  if (read.error) {
    if (cloudTableAbsent(read.error)) return { ok: true, cloud: 'absent', counts: null };
    return { ok: true, cloud: 'present', counts: null };
  }
  const rows = callerOwnedRows(read.data ? [read.data] : [], session.userId);
  return { ok: true, cloud: 'present', counts: countsFromWorkspace(rows[0]?.payload ?? null) };
}

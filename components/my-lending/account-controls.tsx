'use client';

import { useEffect, useState } from 'react';
import {
  deleteLendingAccountAction,
  exportLendingAccountAction,
  lendingAccountActivityAction,
} from '@/actions/account';
import { presentLendingAccountActivity, type ActivityMetric } from '@/lib/my-lending/account-activity';
import { rememberReleasedAccount } from '@/lib/my-lending/account-tab';
import { isOpaqueAccountId, clearAccountPartition } from '@/lib/my-lending/device-partition';
import { bumpAccountEpoch } from '@/lib/my-lending/plan-owner';
import { loadState } from '@/lib/my-lending/storage';
import { LE_WORKSPACE_REOPEN_KEY } from '@/lib/my-lending/types';
import { useMyLending } from '@/components/my-lending/my-lending-provider';
import { Button } from '@/components/ui/button';

export function AccountControls() {
  const { user } = useMyLending();
  const accountId = isOpaqueAccountId(user?.id) ? user.id : null;
  const [armed, setArmed] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [metrics, setMetrics] = useState<ActivityMetric[] | null>(null);

  useEffect(() => {
    if (!accountId) return;
    let cancelled = false;
    void lendingAccountActivityAction(accountId).then((result) => {
      if (cancelled) return;
      setMetrics(presentLendingAccountActivity(result.ok ? result.counts : null));
    });
    return () => {
      cancelled = true;
    };
  }, [accountId]);

  if (!accountId) return null;

  async function onExport() {
    if (!accountId) return;
    const cloud = await exportLendingAccountAction(accountId);
    const body = {
      exportedAt: new Date().toISOString(),
      local: loadState(),
      cloud,
    };
    const blob = new Blob([JSON.stringify(body, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'my-lending-account.json';
    link.click();
    URL.revokeObjectURL(url);
    setMessage(cloud.ok ? 'Export downloaded for this account.' : 'Export saved this device copy only.');
  }

  async function onDelete() {
    if (!accountId) return;
    rememberReleasedAccount(accountId);
    const result = await deleteLendingAccountAction(accountId);
    if (!result.ok) {
      setMessage('This account was not deleted.');
      setArmed(false);
      return;
    }
    clearAccountPartition(localStorage, accountId);
    try {
      sessionStorage.removeItem(`${LE_WORKSPACE_REOPEN_KEY}:user:${accountId}`);
    } catch {
      // The account key is already gone.
    }
    bumpAccountEpoch();
    window.dispatchEvent(new CustomEvent('lth-my-lending-store'));
    setArmed(false);
    setMessage('Research for this account was deleted on this device.');
    setMetrics(presentLendingAccountActivity(null));
  }

  return (
    <section className="mt-4 rounded-xl border border-zinc-200 bg-white p-4" aria-label="Lending account">
      <h2 className="text-sm font-semibold text-[#0A2540]">This Lending account</h2>
      <p className="mt-1 text-xs leading-relaxed text-zinc-500">
        Export and delete apply to the signed-in account. Guest research on this device stays in place.
      </p>
      {metrics ? (
        <ul className="mt-3 space-y-1 text-xs text-zinc-600">
          {metrics.map((metric) => (
            <li key={metric.id}>
              {metric.label}: {metric.status === 'counted' ? metric.value : 'Unavailable'}
            </li>
          ))}
        </ul>
      ) : null}
      <div className="mt-3 flex flex-wrap gap-2">
        <Button type="button" size="sm" variant="outline" onClick={() => void onExport()}>
          Export account
        </Button>
        {armed ? (
          <Button type="button" size="sm" variant="outline" className="border-rose-200 text-rose-800" onClick={() => void onDelete()}>
            Confirm delete
          </Button>
        ) : (
          <Button type="button" size="sm" variant="ghost" className="text-rose-700" onClick={() => setArmed(true)}>
            Delete account research
          </Button>
        )}
      </div>
      {message ? <p className="mt-2 text-xs text-zinc-500">{message}</p> : null}
    </section>
  );
}

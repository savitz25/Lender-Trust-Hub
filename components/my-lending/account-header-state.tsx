'use client';

import { useMyLendingOptional } from '@/components/my-lending/my-lending-provider';
import { accountHeaderModel, ASK_SIGN_IN_HREF } from '@/lib/my-lending/silent-entry';

export function AccountHeaderState({ variant }: { variant: 'bar' | 'drawer' }) {
  const user = useMyLendingOptional()?.user;
  const meta = user?.user_metadata as Record<string, unknown> | undefined;
  const full = meta?.full_name;
  const name = meta?.name;
  const model = accountHeaderModel({
    email: user?.email,
    name: typeof full === 'string' ? full : typeof name === 'string' ? name : null,
    present: Boolean(user),
  });

  if (!model.signedIn) {
    return (
      <a
        href={ASK_SIGN_IN_HREF}
        className={variant === 'drawer' ? 'th-drawer-link' : 'th-btn-secondary'}
      >
        Sign in
      </a>
    );
  }

  if (variant === 'drawer') {
    return (
      <span className="th-drawer-link" aria-label={`Signed in, ${model.label}`}>
        {model.initials}
        <span className="ml-2">{model.label}</span>
      </span>
    );
  }

  return (
    <span className="th-btn-icon" aria-label={`Signed in, ${model.label}`} title={model.label}>
      {model.initials}
    </span>
  );
}

import type { Metadata } from 'next';
import Link from 'next/link';

import { ASK_MY_TRUSTHUB_URL, handoffErrorCopy } from '@/lib/my-lending/linking/handoff-error-copy';

export const metadata: Metadata = {
  title: 'Ask sign-in did not finish — My Lending',
  description: 'The Ask Trust Hub sign-in to Lender Trust Hub did not finish.',
  robots: { index: false, follow: false },
};

type Props = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export default async function MyLendingHandoffErrorPage({ searchParams }: Props) {
  const params = await searchParams;
  const raw = params.reason;
  const reason = typeof raw === 'string' ? raw : null;
  const copy = handoffErrorCopy(reason);

  return (
    <div className="lth-hero-wash border-b border-zinc-200/80">
      <div className="container mx-auto max-w-2xl px-4 py-10 md:py-14">
        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-emerald-800">
          My Lending
        </p>
        <h1 className="mt-2 text-3xl font-semibold tracking-tight text-[#0A2540]">
          {copy.title}
        </h1>
        <p className="mt-3 max-w-2xl text-base leading-relaxed text-zinc-600">
          {copy.body}
        </p>
        <p className="mt-6 flex flex-col gap-3 text-sm sm:flex-row sm:items-center sm:gap-2">
          <a
            href={ASK_MY_TRUSTHUB_URL}
            className="inline-flex min-h-11 items-center font-medium text-emerald-800 hover:underline"
          >
            Open My TrustHub on Ask Trust Hub
          </a>
          <span className="hidden text-zinc-400 sm:inline" aria-hidden="true">
            ·
          </span>
          <Link
            href="/my-lending"
            className="inline-flex min-h-11 items-center font-medium text-emerald-800 hover:underline"
          >
            Sign in to Lender Trust Hub
          </Link>
        </p>
      </div>
    </div>
  );
}

export const HANDOFF_ERROR_COPY: Record<string, { title: string; body: string }> = {
  linking_disabled: {
    title: 'Ask sign-in is turned off',
    body: 'Lender Trust Hub is not accepting Ask Trust Hub sign-in right now. You can return to Ask or sign in on Lender Trust Hub.',
  },
  linking_unconfigured: {
    title: 'Ask sign-in is not ready',
    body: 'Lender Trust Hub could not verify an Ask Trust Hub sign-in. You can return to Ask or sign in on Lender Trust Hub.',
  },
  origin_rejected: {
    title: 'This sign-in did not come from Ask Trust Hub',
    body: 'The sign-in request was refused because it did not start on Ask Trust Hub. Return to Ask and try again, or sign in on Lender Trust Hub.',
  },
  cookie_missing: {
    title: 'This browser did not start the Ask sign-in',
    body: 'Start again from Lender Trust Hub so this browser can finish the Ask Trust Hub sign-in. You can also sign in on Lender Trust Hub.',
  },
  cookie_mismatch: {
    title: 'This browser does not match the Ask sign-in',
    body: 'The sign-in nonce did not match this browser. Start again from Lender Trust Hub, or sign in on Lender Trust Hub.',
  },
  browser_mismatch: {
    title: 'The Ask sign-in does not match this browser',
    body: 'The signed Ask Trust Hub assertion did not match this browser. Start again, or sign in on Lender Trust Hub.',
  },
  expired: {
    title: 'The Ask sign-in expired',
    body: 'That Ask Trust Hub sign-in is no longer valid. Return to Ask and try again, or sign in on Lender Trust Hub.',
  },
  replayed: {
    title: 'The Ask sign-in was already used',
    body: 'That Ask Trust Hub sign-in can be used only once. Return to Ask and try again, or sign in on Lender Trust Hub.',
  },
  signature_rejected: {
    title: 'The Ask sign-in could not be verified',
    body: 'Lender Trust Hub could not verify the Ask Trust Hub signature. Return to Ask and try again, or sign in on Lender Trust Hub.',
  },
  audience_rejected: {
    title: 'The Ask sign-in was not issued for Lender Trust Hub',
    body: 'That assertion was not issued for this site. Return to Ask and try again, or sign in on Lender Trust Hub.',
  },
  issuer_rejected: {
    title: 'The Ask sign-in was not issued by Ask Trust Hub',
    body: 'That assertion was not issued by Ask Trust Hub. Return to Ask and try again, or sign in on Lender Trust Hub.',
  },
  claims_rejected: {
    title: 'The Ask sign-in was incomplete',
    body: 'Lender Trust Hub could not read that Ask Trust Hub sign-in. Return to Ask and try again, or sign in on Lender Trust Hub.',
  },
  revoked: {
    title: 'This Ask link was revoked',
    body: 'The linked Ask Trust Hub account is revoked on Lender Trust Hub. Sign in on Lender Trust Hub, or return to Ask.',
  },
  proof_required: {
    title: 'An existing Lender account needs a separate sign-in',
    body: 'A Lender Trust Hub account already uses this email. Ask sign-in will not attach that account. Sign in on Lender Trust Hub, or return to Ask.',
  },
  conflict: {
    title: 'An existing Lender account needs a separate sign-in',
    body: 'A Lender Trust Hub account already uses this email. Ask sign-in will not attach that account. Sign in on Lender Trust Hub, or return to Ask.',
  },
  email_unverified: {
    title: 'Ask needs a verified email',
    body: 'Ask Trust Hub did not provide a verified email for this sign-in. Return to Ask, or sign in on Lender Trust Hub.',
  },
  session_unavailable: {
    title: 'Lender could not start a session',
    body: 'The Ask Trust Hub sign-in was accepted, but Lender Trust Hub could not start a session. Try again, or sign in on Lender Trust Hub.',
  },
  identity_store_unavailable: {
    title: 'Lender could not finish the Ask sign-in',
    body: 'Lender Trust Hub could not reach the account store. Try again later, or sign in on Lender Trust Hub.',
  },
};

export function handoffErrorCopy(reason: string | null | undefined): { title: string; body: string } {
  if (reason && HANDOFF_ERROR_COPY[reason]) return HANDOFF_ERROR_COPY[reason];
  return {
    title: 'Ask sign-in did not finish',
    body: 'Lender Trust Hub could not complete the Ask Trust Hub sign-in. Return to Ask and try again, or sign in on Lender Trust Hub.',
  };
}

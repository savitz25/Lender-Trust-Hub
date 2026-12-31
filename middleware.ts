import { type NextRequest, NextResponse } from 'next/server';
import { updateSession } from '@/lib/supabase/middleware';
import { dispositionForPathname } from '@/lib/seo/retired-paths';
import { normalizedPublishedStatePath } from '@/lib/seo/published-state-path';
import { STATE_BY_CODE } from '@/lib/fdic/states';

/**
 * Edge middleware:
 * - Admin gate (shared secret cookie)
 * - Supabase session refresh for auth cookies (sitewide, light)
 */
const ADMIN_COOKIE = 'lth_admin_session';

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const retired = dispositionForPathname(pathname);
  if (retired.action === 'gone') {
    return new NextResponse('Gone', {
      status: 410,
      headers: { 'content-type': 'text/plain; charset=utf-8' },
    });
  }
  if (retired.action === 'redirect') {
    const url = request.nextUrl.clone();
    url.pathname = retired.pathname;
    url.search = '';
    return NextResponse.redirect(url, retired.status);
  }

  const fdicCode = pathname.match(/^\/fdic-insured-banks\/([A-Za-z]{2})\/?$/);
  const fdicState = fdicCode && STATE_BY_CODE.get(fdicCode[1].toUpperCase());
  if (fdicState) {
    const url = new URL(request.url);
    url.pathname = `/fdic-insured-banks/${fdicState.slug}`;
    return NextResponse.redirect(url, 301);
  }

  const statePath = normalizedPublishedStatePath(pathname);
  if (statePath) {
    const url = request.nextUrl.clone();
    url.pathname = statePath;
    return NextResponse.redirect(url, 308);
  }

  if (pathname.startsWith('/admin')) {
    const isLogin = pathname === '/admin/login';
    const isApi = pathname.startsWith('/admin/api');
    if (isLogin || isApi) {
      return NextResponse.next();
    }
    const secret = process.env.ADMIN_SECRET?.trim();
    const cookie = request.cookies.get(ADMIN_COOKIE)?.value;
    if (!secret || cookie !== secret) {
      const loginUrl = request.nextUrl.clone();
      loginUrl.pathname = '/admin/login';
      loginUrl.searchParams.set('next', pathname);
      return NextResponse.redirect(loginUrl);
    }
    return NextResponse.next();
  }

  if ((request.nextUrl.searchParams.get('src') || '').toLowerCase() === 'ask') {
    const { parseLenderAskHandoff } = await import('@/lib/search-handoff/parse');
    const {
      isResolvedLenderAskPath,
      resolveLenderAskHandoff,
      shouldRedirectLenderAskEntry,
    } = await import('@/lib/search-handoff/resolve');
    const ctx = parseLenderAskHandoff(request.nextUrl.searchParams);
    if (ctx) {
      const dest = resolveLenderAskHandoff(ctx);
      if (shouldRedirectLenderAskEntry(pathname) && !isResolvedLenderAskPath(pathname, dest)) {
        const destUrl = request.nextUrl.clone();
        const qIndex = dest.href.indexOf('?');
        destUrl.pathname = qIndex === -1 ? dest.href : dest.href.slice(0, qIndex);
        destUrl.search = qIndex === -1 ? '' : dest.href.slice(qIndex);
        return NextResponse.redirect(destUrl, 307);
      }
    }
  }

  return updateSession(request);
}

export const config = {
  matcher: [
    // Keep /api/* on this matcher so updateSession can refresh existing sb-*
    // cookies. Exclude specialist-identity so consume/revoke never inherit
    // leftover Account A cookies from middleware refresh.
    '/((?!_next/static|_next/image|favicon.ico|api/specialist-identity(?:/|$)|.*\\.(?:svg|png|jpg|jpeg|gif|webp|avif|ico|woff2|woff|ttf|otf|xml|txt|webmanifest)$).*)',
  ],
};

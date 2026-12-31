'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import type { User } from '@supabase/supabase-js';
import { createBrowserSupabaseClient } from '@/lib/supabase/client';
import { accountFlightApplies, captureAccountFlight } from '@/lib/my-lending/account-upload';
import {
  ACCOUNT_PLAN_RELEASE_COOKIE,
} from '@/lib/my-lending/account-plan-release-cookie';
import {
  applyExternalAuthStorageEvent,
  applyServerAccountPlanRelease,
  clearReleasedAccountMarker,
  handleLendingAuthIdentity,
  releasedAccountMatchesActive,
} from '@/lib/my-lending/account-tab';
import { markIdentityCheckFinished, markIdentityCheckPending } from '@/lib/my-lending/plan-owner';
import {
  getMyLendingStorageMode,
  registerMyLendingCloudPush,
} from '@/lib/my-lending/storage';
import {
  pullMyLendingWorkspace,
  scheduleMyLendingCloudPush,
  type SyncPullResult,
} from '@/lib/my-lending/sync';

type AuthContext = 'lender' | 'general';

export type WorkspaceStorageInfo = {
  mode: 'guest' | 'signed_in';
  syncStatus: 'idle' | 'syncing' | 'synced' | 'local_only' | 'error';
  lastPull?: SyncPullResult;
};

type MyLendingContextValue = {
  user: User | null;
  loading: boolean;
  authOpen: boolean;
  authContext: AuthContext;
  redirectPath: string;
  workspaceStorage: WorkspaceStorageInfo;
  openAuth: (opts?: { context?: AuthContext; redirectPath?: string }) => void;
  closeAuth: () => void;
  requireAuth: (opts?: { context?: AuthContext; redirectPath?: string }) => boolean;
  /**
   * Sign out the session and hide the account partition.
   * Guest research stays on this device. The account cache stays on its own key.
   */
  signOutLocal: () => Promise<void>;
};

const MyLendingContext = createContext<MyLendingContextValue | null>(null);

/**
 * Network identity shell for My Lending.
 * Guest-labelled research moves into the signed-in partition.
 * Unlabelled device research stays on the guest key and is not uploaded.
 * Sign-out hides the account partition and does not delete guest research.
 */
export function MyLendingProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [authOpen, setAuthOpen] = useState(false);
  const [authContext, setAuthContext] = useState<AuthContext>('general');
  const [redirectPath, setRedirectPath] = useState('/my-lending');
  const [workspaceStorage, setWorkspaceStorage] = useState<WorkspaceStorageInfo>({
    mode: 'guest',
    syncStatus: 'local_only',
  });

  useEffect(() => {
    registerMyLendingCloudPush((userId, state) => {
      scheduleMyLendingCloudPush(userId, state);
      setWorkspaceStorage((prev) => ({
        ...prev,
        mode: 'signed_in',
        syncStatus: prev.syncStatus === 'error' ? 'error' : 'synced',
      }));
    });
    return () => registerMyLendingCloudPush(null);
  }, []);

  useEffect(() => {
    const supabase = createBrowserSupabaseClient();
    if (!supabase) {
      markIdentityCheckFinished();
      const finishLoading = window.setTimeout(() => setLoading(false), 0);
      return () => window.clearTimeout(finishLoading);
    }

    let mounted = true;
    markIdentityCheckPending();

    function applyIdentity(nextUser: User | null) {
      const identity = handleLendingAuthIdentity(nextUser?.id ?? null);
      const flight = captureAccountFlight();
      if (!nextUser) {
        if (!mounted || !accountFlightApplies(flight)) return;
        setWorkspaceStorage({ mode: 'guest', syncStatus: 'local_only' });
        return;
      }
      if (!mounted) return;
      setWorkspaceStorage({ mode: identity.mode, syncStatus: 'syncing' });
      void pullMyLendingWorkspace(nextUser.id).then((result) => {
        if (!mounted || !accountFlightApplies(flight)) return;
        setWorkspaceStorage({
          mode: getMyLendingStorageMode(),
          syncStatus:
            result === 'error'
              ? 'error'
              : result === 'skipped'
                ? 'local_only'
                : 'synced',
          lastPull: result,
        });
      });
    }

    const flightAtLoad = captureAccountFlight();
    supabase.auth.getUser().then(({ data }) => {
      if (!mounted || !accountFlightApplies(flightAtLoad)) return;
      const next = data.user ?? null;
      setUser(next);
      setLoading(false);
      applyIdentity(next);
    });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, session) => {
      const nextUser = session?.user ?? null;
      setUser(nextUser);
      setLoading(false);
      if (event === 'SIGNED_IN' && nextUser) {
        setAuthOpen(false);
      }
      applyIdentity(nextUser);
    });

    let authErrorTimer: number | undefined;
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      const auth = params.get('auth');
      if (auth === 'error') {
        authErrorTimer = window.setTimeout(() => setAuthOpen(true), 0);
      }
    }

    return () => {
      mounted = false;
      if (authErrorTimer !== undefined) window.clearTimeout(authErrorTimer);
      subscription.unsubscribe();
    };
  }, []);

  useEffect(() => {
    function hideReleasedPartition() {
      if (!releasedAccountMatchesActive()) return;
      clearReleasedAccountMarker();
      handleLendingAuthIdentity(null);
      setUser(null);
      setWorkspaceStorage({ mode: 'guest', syncStatus: 'local_only' });
    }

    function onStorage(event: StorageEvent) {
      if (applyExternalAuthStorageEvent(event.key, event.newValue)) {
        setUser(null);
        setWorkspaceStorage({ mode: 'guest', syncStatus: 'local_only' });
      }
    }

    function onFocus() {
      const released = applyServerAccountPlanRelease(document.cookie, () => {
        document.cookie = `${ACCOUNT_PLAN_RELEASE_COOKIE}=; Path=/; Max-Age=0`;
      });
      if (released) hideReleasedPartition();
    }

    window.addEventListener('storage', onStorage);
    window.addEventListener('focus', onFocus);
    return () => {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('focus', onFocus);
    };
  }, []);

  const openAuth = useCallback(
    (opts?: { context?: AuthContext; redirectPath?: string }) => {
      if (opts?.context) setAuthContext(opts.context);
      if (opts?.redirectPath) setRedirectPath(opts.redirectPath);
      setAuthOpen(true);
    },
    []
  );

  const closeAuth = useCallback(() => setAuthOpen(false), []);

  const requireAuth = useCallback(
    (opts?: { context?: AuthContext; redirectPath?: string }) => {
      if (user) return true;
      openAuth(opts);
      return false;
    },
    [openAuth, user]
  );

  const signOutLocal = useCallback(async () => {
    const flight = captureAccountFlight();
    const supabase = createBrowserSupabaseClient();
    await supabase?.auth.signOut();
    if (!accountFlightApplies(flight)) return;
    setUser(null);
    handleLendingAuthIdentity(null);
    setWorkspaceStorage({ mode: 'guest', syncStatus: 'local_only' });
  }, []);

  const value = useMemo<MyLendingContextValue>(
    () => ({
      user,
      loading,
      authOpen,
      authContext,
      redirectPath,
      workspaceStorage,
      openAuth,
      closeAuth,
      requireAuth,
      signOutLocal,
    }),
    [
      user,
      loading,
      authOpen,
      authContext,
      redirectPath,
      workspaceStorage,
      openAuth,
      closeAuth,
      requireAuth,
      signOutLocal,
    ]
  );

  return <MyLendingContext.Provider value={value}>{children}</MyLendingContext.Provider>;
}

export function useMyLending() {
  const ctx = useContext(MyLendingContext);
  if (!ctx) {
    throw new Error('useMyLending must be used within MyLendingProvider');
  }
  return ctx;
}

/** Safe hook when provider may be absent */
export function useMyLendingOptional() {
  return useContext(MyLendingContext);
}

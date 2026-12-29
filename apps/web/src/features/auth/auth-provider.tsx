"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { User, onAuthStateChanged } from "firebase/auth";
import {
  useCallback,
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { firebaseAuth } from "@/lib/firebase";
import {
  accountQueryKey,
  fetchAccount,
  type AppAccount,
} from "@/features/auth/account-api";
import { clearSessionCache } from "./session-cache";
import { guardSessionHistory, recordSession, type HistorySession } from "@/lib/session-history";

export type AccountState = "unauthenticated" | "needs_onboarding" | "ready";

export type AuthSessionState =
  | { status: "checking_firebase" }
  | { status: "unauthenticated" }
  | { status: "checking_account"; firebaseUser: User }
  | { status: "needs_onboarding"; firebaseUser: User }
  | { status: "ready"; account: AppAccount; firebaseUser: User }
  | { status: "error"; firebaseUser: User | null; message: string };

type AuthContextValue = {
  account: AppAccount | null;
  firebaseUser: User | null;
  refreshAccount: (options?: {
    forceTokenRefresh?: boolean;
  }) => Promise<AccountState>;
  session: AuthSessionState;
};

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export const getAuthSessionError = (session: AuthSessionState) =>
  session.status === "error" ? session.message : "";

export const isAuthSessionReady = (session: AuthSessionState) =>
  session.status === "ready";

export const isAuthSessionLoading = (session: AuthSessionState) =>
  session.status === "checking_firebase" ||
  session.status === "checking_account";

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const queryClient = useQueryClient();
  const [identity, setIdentity] = useState<{ user: User | null; history: HistorySession | null }>();
  const [restarting, setRestarting] = useState(false);
  const firebaseUser = identity?.user ?? null;
  const isCheckingFirebase = identity === undefined;
  const rendered = useRef<HistorySession | null>(null);
  useLayoutEffect(() => {
    // The last committed screen can lag the Firebase observer during sign-out.
    rendered.current = identity?.history ?? null;
  }, [identity]);
  const accountQuery = useQuery({
    enabled: Boolean(firebaseUser),
    queryKey: firebaseUser ? accountQueryKey(firebaseUser.uid) : ["account"],
    queryFn: () => {
      if (!firebaseUser) {
        throw new Error("Sign in to continue.");
      }

      return fetchAccount(firebaseUser);
    },
  });

  const refreshAccount = useCallback(async (options?: {
    forceTokenRefresh?: boolean;
  }): Promise<AccountState> => {
    const firebaseUser = firebaseAuth.currentUser;

    if (!firebaseUser) {
      queryClient.removeQueries({ queryKey: ["account"] });
      return "unauthenticated";
    }

    try {
      const account = await queryClient.fetchQuery({
        queryKey: accountQueryKey(firebaseUser.uid),
        queryFn: () => fetchAccount(firebaseUser, options),
        staleTime: 0,
      });

      return account.status === "ready" ? "ready" : "needs_onboarding";
    } catch {
      return "unauthenticated";
    }
  }, [queryClient]);

  useEffect(() => {
    if (restarting) {
      // The old tree and its unsaved-change handlers have now unmounted.
      // A fresh document re-reads actual Firebase persistence before rendering.
      window.location.reload();
      return;
    }
    let history: HistorySession | null = null;
    const release = guardSessionHistory(
      window,
      () => rendered.current,
      () => firebaseAuth.currentUser?.uid,
      () => setRestarting(true),
    );
    const unsubscribe = onAuthStateChanged(firebaseAuth, (nextUser) => {
      history = recordSession(window, history, nextUser?.uid);
      clearSessionCache(queryClient);
      setIdentity({ user: nextUser, history });
    });
    return () => {
      unsubscribe();
      release();
    };
  }, [queryClient, restarting]);

  const session = useMemo<AuthSessionState>(() => {
    if (isCheckingFirebase) {
      return { status: "checking_firebase" };
    }

    if (!firebaseUser) {
      return { status: "unauthenticated" };
    }

    if (accountQuery.isPending) {
      return { status: "checking_account", firebaseUser };
    }

    if (accountQuery.isError) {
      return {
        firebaseUser,
        message:
          accountQuery.error instanceof Error
            ? accountQuery.error.message
            : "Could not load account.",
        status: "error",
      };
    }

    if (accountQuery.data.status === "needs_onboarding") {
      return { status: "needs_onboarding", firebaseUser };
    }

    return {
      account: accountQuery.data.user,
      firebaseUser,
      status: "ready",
    };
  }, [
    accountQuery.data,
    accountQuery.error,
    accountQuery.isError,
    accountQuery.isPending,
    firebaseUser,
    isCheckingFirebase,
  ]);

  const account = session.status === "ready" ? session.account : null;

  const value = useMemo(
    () => ({
      account,
      firebaseUser,
      refreshAccount,
      session,
    }),
    [account, firebaseUser, refreshAccount, session]
  );

  if (restarting) return (
    <main className="session-restart">
      <p role="status">Checking your account…</p>
      <button type="button" onClick={() => window.location.reload()}>Reload</button>
    </main>
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const value = useContext(AuthContext);

  if (!value) {
    throw new Error("useAuth must be used inside AuthProvider.");
  }

  return value;
}

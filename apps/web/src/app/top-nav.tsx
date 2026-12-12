"use client";

import Link from "next/link";
import { isAuthSessionLoading, isAuthSessionReady, useAuth } from "@/features/auth/auth-provider";
import styles from "./top-nav.module.css";

export function TopNav() {
  const { session } = useAuth();
  const ready = isAuthSessionReady(session);

  return (
    <nav aria-label="Main" className={styles.topNav}>
      <Link className={styles.brand} href="/" aria-label="Digital Content home">
        <svg aria-hidden="true" viewBox="0 0 32 32">
          <rect width="32" height="32" rx="10" fill="var(--accent)" />
          <path d="M9 8h6a8 8 0 0 1 0 16H9z" fill="var(--accent-foreground)" />
          <circle cx="15" cy="16" r="4" fill="var(--accent)" />
        </svg>
        Digital Content
      </Link>
      {ready && <Link className={styles.subscriptions} href="/me/subscriptions">Subscriptions</Link>}
      {!isAuthSessionLoading(session) && (
        <Link className={styles.profile} href={ready ? "/me" : "/auth"}>
          <svg aria-hidden="true" viewBox="0 0 24 24">
            <path d="M20 21a8 8 0 0 0-16 0" />
            <circle cx="12" cy="7" r="4" />
          </svg>
          {ready ? "My profile" : "Sign in"}
        </Link>
      )}
    </nav>
  );
}

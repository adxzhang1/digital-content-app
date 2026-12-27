"use client";

import { Crown } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { isAuthSessionLoading, useAuth } from "@/features/auth/auth-provider";
import { signInLink } from "@/features/auth/flow";
import { Memberships } from "@/features/billing/membership";
import { SubscriptionList } from "@/features/subscriptions/subscription-list";
import styles from "./page.module.css";

function Billing() {
  const params = useSearchParams();
  return <Memberships checkout={params.get("checkout")} profileId={params.get("profileId")} />;
}

export default function SubscriptionsPage() {
  const { account, session } = useAuth();
  return (
    <main className={styles.page}>
      <h1>Memberships</h1>
      {isAuthSessionLoading(session) ? (
        <p role="status">Checking your account…</p>
      ) : account ? (
        <>
          <Suspense fallback={<p role="status">Loading memberships…</p>}>
            <Billing />
          </Suspense>
          <SubscriptionList key={account.userId} />
        </>
      ) : (
        <section className={styles.guest}>
          <span><Crown aria-hidden size={26} /></span>
          <h2>Keep up with your creators</h2>
          <p>Sign in to see who you follow, manage memberships and access exclusive posts.</p>
          <Link href={signInLink("/me/subscriptions/")}>
            {session.status === "unauthenticated" ? "Sign in" : "Continue to account"}
          </Link>
        </section>
      )}
    </main>
  );
}

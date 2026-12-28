"use client";

import { ArrowRight } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { isAuthSessionLoading, useAuth } from "@/features/auth/auth-provider";
import { signInLink } from "@/features/auth/flow";
import { Memberships } from "@/features/billing/membership";
import { MemberPass } from "@/features/billing/member-pass";
import community from "@/features/community/page.module.css";
import { OriginalFollows } from "@/features/subscriptions/original-follows";
import { SubscriptionList } from "@/features/subscriptions/subscription-list";
import styles from "./page.module.css";

function Billing() {
  const params = useSearchParams();
  return <Memberships checkout={params.get("checkout")} profileId={params.get("profileId")} />;
}

export default function SubscriptionsPage() {
  const { account, session } = useAuth();
  const guest = session.status === "unauthenticated";
  return (
    <main className={community.page}>
      <h1>Memberships</h1>
      {isAuthSessionLoading(session) ? (
        <p role="status">Checking your account…</p>
      ) : account ? (
        <div className={styles.columns}>
          <Suspense fallback={<p role="status">Loading memberships…</p>}>
            <Billing />
          </Suspense>
          <div className={styles.following} key={account.userId}>
            <OriginalFollows account={account} />
            <SubscriptionList />
          </div>
        </div>
      ) : (
        <div className={guest ? styles.guest : undefined}>
          {guest && <OriginalFollows account={null} />}
          <section className={guest ? styles.invitation : community.invitation}>
            <MemberPass />
            <div>
              <h2>Keep up with your favorite creators</h2>
              <p>Sign in to manage memberships and see the accounts you follow.</p>
              <div className={community.actions}>
                <Link href={signInLink("/me/subscriptions/")}>
                  {guest ? "Sign in" : "Continue to account"}
                  <ArrowRight size={17} aria-hidden />
                </Link>
              </div>
            </div>
          </section>
        </div>
      )}
    </main>
  );
}

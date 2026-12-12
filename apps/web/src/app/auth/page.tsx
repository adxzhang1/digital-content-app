"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useCallback } from "react";
import { authDestination } from "@/features/auth/flow";
import { AuthFlow } from "./auth-flow";
import styles from "./page.module.css";

function Account() {
  const router = useRouter();
  const params = useSearchParams();
  const destination = authDestination(params.get("next"));
  const handleReady = useCallback(
    () => router.replace(destination),
    [router, destination],
  );
  return (
    <AuthFlow signup={params.get("mode") === "signup"} onReady={handleReady} />
  );
}

export default function AuthPage() {
  return (
    <main className={styles.page}>
      <Link href="/" className={styles.brand}>
        <span>D</span> Digital Content
      </Link>
      <section className={styles.panel}>
        <Suspense fallback={<p role="status">Loading…</p>}>
          <Account />
        </Suspense>
      </section>
      <Link href="/" className={styles.home}>
        ← Back to home
      </Link>
    </main>
  );
}

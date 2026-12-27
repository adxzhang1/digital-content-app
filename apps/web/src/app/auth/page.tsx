"use client";

import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useCallback } from "react";
import { authDestination } from "@/features/auth/flow";
import { AuthFlow } from "./auth-flow";
import styles from "./page.module.css";

function Account() {
  const router = useRouter();
  const params = useSearchParams();
  const destination = authDestination(params.get("next") ?? "/");
  const handleReady = useCallback(() => {
    // The CDN resolves dynamic usernames to the exported profile shell.
    if (destination.startsWith("/profiles/")) {
      window.location.replace(destination);
    } else {
      router.replace(destination);
    }
  }, [router, destination]);
  return (
    <AuthFlow
      key={params.get("mode")}
      signup={params.get("mode") === "signup"}
      onReady={handleReady}
    />
  );
}

export default function AuthPage() {
  return (
    <main className={styles.page}>
      <section className={styles.panel}>
        <Suspense fallback={<p role="status">Loading…</p>}>
          <Account />
        </Suspense>
      </section>
      <Link href="/" className={styles.home}>
        <ArrowLeft size={16} aria-hidden /> Back to home
      </Link>
    </main>
  );
}

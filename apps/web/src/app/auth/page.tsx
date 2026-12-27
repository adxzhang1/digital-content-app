import Image from "next/image";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { Suspense } from "react";
import { AuthFlow } from "./auth-flow";
import styles from "./page.module.css";

export const metadata = { title: "Your account" };

export default function AuthPage() {
  return (
    <main className={styles.page}>
      <figure className={styles.print}>
        <Image
          src="/editorial/06.webp"
          alt="An artist on a ladder painting a blue and orange canvas"
          width={412}
          height={621}
          loading="eager"
        />
        <Image src="/editorial/15.webp" alt="" width={333} height={504} />
        <figcaption>
          <span>In the studio</span>
          <Link href="/about/#originals">Orbit Originals</Link>
        </figcaption>
      </figure>
      <section className={styles.panel}>
        <Suspense fallback={<p role="status">Loading…</p>}>
          <AuthFlow />
        </Suspense>
        <Link href="/" className={styles.home}>
          <ArrowLeft size={16} aria-hidden /> Back to home
        </Link>
      </section>
    </main>
  );
}

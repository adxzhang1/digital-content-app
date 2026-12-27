"use client";

import { useEffect, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import Link from "next/link";
import {
  Bell, Bookmark, CircleUserRound, Compass, Crown, House, LayoutDashboard, Orbit,
  Menu, Plus, UserRound, type LucideIcon,
} from "lucide-react";
import { useAuth } from "@/features/auth/auth-provider";
import { signInLink } from "@/features/auth/flow";
import { signOutCurrentUser } from "@/lib/auth-client";
import { Modal } from "./modal";
import styles from "./navigation.module.css";

const destinations: [string, string, LucideIcon][] = [
  ["/", "Home", House],
  ["/explore/", "Explore", Compass],
  ["/saved/", "Saved", Bookmark],
  ["/orbits/", "Orbits", Orbit],
  ["/activity/", "Activity", Bell],
  ["/me/subscriptions/", "Memberships", Crown],
  ["/me/", "Creator Studio", LayoutDashboard],
];

export function Logo() {
  return (
    <Link className={styles.logo} href="/" aria-label="Orbit home">
      <svg viewBox="0 0 48 48" width="42" height="42" aria-hidden="true">
        <image href="/icon.svg" width="48" height="48" />
      </svg>
      <span>orbit</span>
    </Link>
  );
}

function More({ close }: { close: () => void }) {
  const { account, firebaseUser } = useAuth();
  const router = useRouter();
  const [error, setError] = useState(false);
  return (
    <Modal onClose={close} title="More on Orbit">
      <div className={styles.more}>
        <Link onClick={close} href="/activity/"><Bell size={20}/> Activity</Link>
        <Link onClick={close} href="/orbits/"><Orbit size={20}/> My orbits</Link>
        <Link onClick={close} href="/me/">Creator Studio</Link>
        <Link onClick={close} href="/me/subscriptions/">Following &amp; memberships</Link>
        {account && <a href={`/profiles/${account.username}/`}>My public profile</a>}
        <Link onClick={close} href="/about/">About Orbit &amp; community guidelines</Link>
        {firebaseUser ? (
          <button type="button" onClick={async () => {
            try {
              await signOutCurrentUser();
              router.push("/"); close();
            } catch {
              setError(true);
            }
          }}>Sign out</button>
        ) : <Link onClick={close} href="/auth/">Sign in</Link>}
        {error && <p role="alert">Couldn’t sign out. Check your connection.</p>}
      </div>
    </Modal>
  );
}

export function Navigation() {
  const pathname = usePathname();
  const { session, account } = useAuth();
  const [open, setOpen] = useState(false);
  const signIn = session.status === "needs_onboarding" ? "Finish setup" : "Sign in";
  const profilePath = account ? `/profiles/${account.username}/` : signInLink(session.status === "checking_firebase" ? "/" : pathname);
  useEffect(() => {
    if (!navigator.maxTouchPoints) return;
    // Safari can leave the virtual keyboard over a dialog after rotation.
    // Dismiss the keyboard while keeping the draft and dialog intact.
    const orientation = screen.orientation ?? matchMedia("(orientation: landscape)");
    const dismissKeyboard = () => {
      const field = document.activeElement;
      if (field instanceof HTMLTextAreaElement ||
          (field instanceof HTMLInputElement && /^(text|search|email|url|password|tel|number)$/.test(field.type))) field.blur();
    };
    orientation.addEventListener("change", dismissKeyboard);
    return () => orientation.removeEventListener("change", dismissKeyboard);
  }, []);
  return (
    <>
      <nav aria-label="Main" className={styles.sidebar}>
        <Logo />
        {destinations.map(([path, label, Icon]) => (
          <Link
            key={path}
            href={path}
            title={label}
            aria-label={label}
            aria-current={pathname === path ? "page" : undefined}
            className={styles.destination}
          >
            <Icon aria-hidden size={23} />
            <span>{label}</span>
          </Link>
        ))}
        <Link aria-label="Create post" title="Create post" href="/me/?create=1" className={styles.create}>
          <Plus size={23} aria-hidden /><span>Create post</span>
        </Link>
        <div className={styles.bottom}>
          <button onClick={() => setOpen(true)} aria-label="More" className={styles.destination}>
            <Menu aria-hidden size={23} /><span>More</span>
          </button>
          {account ? (
            <a className={styles.user} href={profilePath} title={account.displayName}>
              <CircleUserRound size={30} />
              <span>{account.displayName}<small>@{account.username}</small></span>
            </a>
          ) : (
            <Link aria-label={signIn} href={profilePath} className={styles.signin}>
              <UserRound size={20} aria-hidden /><span>{signIn}</span>
            </Link>
          )}
        </div>
      </nav>
      <nav aria-label="Mobile" className={styles.mobile}>
        {destinations.slice(0, 3).map(([path, label, Icon]) => (
          <Link key={path} href={path} aria-current={pathname === path ? "page" : undefined}>
            <Icon aria-hidden size={23} fill={pathname === path && path !== "/explore/" ? "currentColor" : "none"}/>
            {label}
          </Link>
        ))}
        <Link href="/me/?create=1" className={styles.create} aria-label="Create post">
          <Plus aria-hidden />
        </Link>
        <button type="button" onClick={() => setOpen(true)}>
          <Menu aria-hidden size={23} />More
        </button>
      </nav>
      {open && <More close={() => setOpen(false)} />}
    </>
  );
}

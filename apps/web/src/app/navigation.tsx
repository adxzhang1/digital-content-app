"use client";

import { Suspense, useEffect, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import {
  Bell, Bookmark, CircleUserRound, Compass, Feather, House, Orbit,
  CircleHelp, Info, Crown, LayoutDashboard, LogIn, LogOut, Menu, ShieldCheck, VolumeX, type LucideIcon,
} from "lucide-react";
import { useAuth } from "@/features/auth/auth-provider";
import { navigationSignInLink } from "@/features/auth/flow";
import { signOutCurrentUser } from "@/lib/auth-client";
import { MutedCreators } from "./muted-creators";
import { Modal } from "./modal";
import styles from "./navigation.module.css";

const destinations: [string, string, LucideIcon][] = [
  ["/", "Home", House],
  ["/explore/", "Explore", Compass],
  ["/orbits/", "Orbits", Orbit],
  ["/saved/", "Saved", Bookmark],
];

export function Logo() {
  return (
    <Link className={styles.logo} href="/" aria-label="Orbit home">
      <svg viewBox="0 0 48 48" width="42" height="42" aria-hidden="true">
        <image href="/icon.svg" width="48" height="48" />
      </svg>
      <span>Orbit</span>
    </Link>
  );
}

function SignIn({ label, close }: { label: string; close?: () => void }) {
  const pathname = usePathname();
  const params = useSearchParams();
  const { session } = useAuth();
  // CloudFront exports one shared profile shell. Use the real creator
  // path once Firebase has initialized in the browser.
  const current = session.status === "checking_firebase" ? "/" :
    pathname.startsWith("/profiles/") ? window.location.pathname : pathname;
  return (
    <Link aria-label={label} className={close ? undefined : styles.signin} onClick={close}
      href={navigationSignInLink(current, params.toString())}>
      {close && <LogIn size={20} aria-hidden />} {label}
    </Link>
  );
}

function More({ close }: { close: () => void }) {
  const { account, firebaseUser, session } = useAuth();
  const router = useRouter();
  const [error, setError] = useState(false);
  const [managing, manage] = useState(false);
  if (managing) return (
    <Modal onClose={close} title="Muted creators">
      <MutedCreators back={() => manage(false)} />
    </Modal>
  );
  return (
    <Modal onClose={close} title="More on Orbit">
      <div className={styles.more}>
        <Link onClick={close} href="/activity/"><Bell size={20}/> Activity</Link>
        <Link onClick={close} href="/orbits/"><Orbit size={20}/> My orbits</Link>
        <Link onClick={close} href="/me/"><LayoutDashboard size={20} /> Creator Studio</Link>
        {account?.canModerate && (
          <Link onClick={close} href="/moderation/" prefetch={false}><ShieldCheck size={20} /> Moderation</Link>
        )}
        <Link onClick={close} href="/me/subscriptions/"><Crown size={20} /> Following &amp; memberships</Link>
        {account && <a href={`/profiles/${account.username}/`}><CircleUserRound size={20} /> My public profile</a>}
        <button type="button" onClick={() => manage(true)}><VolumeX size={20} /> Muted creators</button>
        <Link onClick={close} href="/help/"><CircleHelp size={20} /> Help &amp; support</Link>
        <Link onClick={close} href="/about/"><Info size={20} /> About Orbit &amp; community guidelines</Link>
        {(!firebaseUser || session.status === "needs_onboarding") && (
          <Suspense>
            <SignIn label={firebaseUser ? "Finish setup" : "Sign in"} close={close} />
          </Suspense>
        )}
        {firebaseUser && (
          <button type="button" onClick={async () => {
            try {
              await signOutCurrentUser();
              router.push("/"); close();
            } catch {
              setError(true);
            }
          }}><LogOut size={20} /> Sign out</button>
        )}
        {error && <p role="alert">Couldn’t sign out. Check your connection.</p>}
      </div>
    </Modal>
  );
}

function Destinations({ current }: { current: string }) {
  return destinations.map(([path, label, Icon]) => (
    <Link key={path} href={path} aria-label={label} aria-current={current === path ? "page" : undefined}>
      <Icon size={22} aria-hidden /><span>{label}</span>
    </Link>
  ));
}

function CurrentSection({ pathname }: { pathname: string }) {
  const params = useSearchParams();
  return <Destinations current={pathname === "/" && params.get("orbit") ? "/orbits/" : pathname} />;
}

export function Navigation() {
  const pathname = usePathname();
  const { session, account } = useAuth();
  const [open, setOpen] = useState(false);
  const signIn = session.status === "needs_onboarding" ? "Finish setup" : "Sign in";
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
  const links = (
    <Suspense fallback={<Destinations current={pathname} />}>
      <CurrentSection pathname={pathname} />
    </Suspense>
  );
  const menu = (
    <button type="button" onClick={() => setOpen(true)} aria-label="More" aria-expanded={open} aria-haspopup="dialog">
      <Menu aria-hidden size={22} /><span>More</span>
    </button>
  );
  return (
    <>
      <header className={styles.masthead}>
        <div className={styles.inner}>
          <Logo />
          <nav aria-label="Main" className={styles.main}>
            {links}
            {account ? (
              <a className={styles.user} href={`/profiles/${account.username}/`} title={account.displayName} aria-label={"@" + account.username}>
                <CircleUserRound size={21} /><span>@{account.username}</span>
              </a>
            ) : (
              <Suspense fallback={<span className={styles.signin}>{signIn}</span>}>
                <SignIn label={signIn} />
              </Suspense>
            )}
          </nav>
          <nav aria-label="Mobile" className={styles.mobile}>
            {links}
            {menu}
          </nav>
          <div className={styles.tools}>
            <Link href="/activity/" title="Activity" aria-label="Activity" aria-current={pathname === "/activity/" ? "page" : undefined}>
              <Bell aria-hidden size={21} />
            </Link>
            <Link aria-label="Create post" title="Create post" href="/me/?create=1" className={styles.create}>
              <Feather size={17} aria-hidden /><span>Create</span>
            </Link>
            {menu}
          </div>
        </div>
      </header>
      {open && <More close={() => setOpen(false)} />}
    </>
  );
}

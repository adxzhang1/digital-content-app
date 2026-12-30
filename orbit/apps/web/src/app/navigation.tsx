"use client";

import { Suspense, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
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
import { Modal } from "@/ui/modal";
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

type MenuVisit = (href: string) => void;

// Next can keep a small scroll offset when the new page's top is technically
// visible behind our fixed header. Wait for the actual URL change so the
// browser can remember the original page's position for Back.
function MenuArrival({ targetRef }: { targetRef: RefObject<string | null> }) {
  const pathname = usePathname();
  const params = useSearchParams();
  useEffect(() => {
    // A history traversal can interrupt an in-flight navigation.
    const cancel = () => { targetRef.current = null; };
    window.addEventListener("popstate", cancel);
    return () => window.removeEventListener("popstate", cancel);
  }, [targetRef]);
  useLayoutEffect(() => {
    const url = targetRef.current;
    targetRef.current = null;
    if (url === window.location.href && !window.location.hash) {
      window.scrollTo({ top: 0, behavior: "instant" });
    }
  }, [pathname, params, targetRef]);
  return null;
}

function SignIn({ label, visit }: { label: string; visit?: MenuVisit }) {
  const pathname = usePathname();
  const params = useSearchParams();
  const { session } = useAuth();
  // CloudFront exports one shared profile shell. Use the real creator
  // path once Firebase has initialized in the browser.
  const current = session.status === "checking_firebase" ? "/" :
    pathname.startsWith("/profiles/") ? window.location.pathname : pathname;
  const href = navigationSignInLink(current, params.toString());
  return (
    <Link aria-label={label} className={visit ? undefined : styles.signin}
      href={href} onNavigate={() => visit?.(href)}>
      {visit && <LogIn size={20} aria-hidden />} {label}
    </Link>
  );
}

function More({ close, visit }: { close: () => void; visit: MenuVisit }) {
  const { account, firebaseUser, session } = useAuth();
  const router = useRouter();
  const [error, setError] = useState(false);
  const [managing, manage] = useState(false);
  // Next leaves modified clicks to the browser. Keep this tab's menu intact.
  const link = (href: string) => ({ href, onNavigate: () => visit(href) });
  if (managing) return (
    <Modal onClose={close} title="Muted creators" dismissOnBackdrop>
      <MutedCreators back={() => manage(false)} />
    </Modal>
  );
  return (
    <Modal onClose={close} title="More on Orbit" dismissOnBackdrop>
      <div className={styles.more}>
        <Link {...link("/activity/")}><Bell size={20}/> Activity</Link>
        <Link {...link("/orbits/")}><Orbit size={20}/> My orbits</Link>
        <Link {...link("/me/")}><LayoutDashboard size={20} /> Creator Studio</Link>
        {account?.canModerate && (
          <Link {...link("/moderation/")} prefetch={false}><ShieldCheck size={20} /> Moderation</Link>
        )}
        <Link {...link("/me/subscriptions/")}><Crown size={20} /> Following &amp; memberships</Link>
        {account && <a href={`/profiles/${account.username}/`}><CircleUserRound size={20} /> My public profile</a>}
        <button type="button" onClick={() => manage(true)}><VolumeX size={20} /> Muted creators</button>
        <Link {...link("/help/")}><CircleHelp size={20} /> Help &amp; support</Link>
        <Link {...link("/about/")}><Info size={20} /> About Orbit &amp; community guidelines</Link>
        {(!firebaseUser || session.status === "needs_onboarding") && (
          <Suspense>
            <SignIn label={firebaseUser ? "Finish setup" : "Sign in"} visit={visit} />
          </Suspense>
        )}
        {firebaseUser && (
          <button type="button" onClick={async () => {
            try {
              await signOutCurrentUser();
              visit("/"); router.push("/");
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
  const targetRef = useRef<string | null>(null);
  const visit = (href: string) => {
    const url = new URL(href, window.location.href);
    targetRef.current = url.hash || url.href === window.location.href ? null : url.href;
    setOpen(false);
  };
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
      <Suspense><MenuArrival targetRef={targetRef} /></Suspense>
      {open && <More close={() => setOpen(false)} visit={visit} />}
    </>
  );
}

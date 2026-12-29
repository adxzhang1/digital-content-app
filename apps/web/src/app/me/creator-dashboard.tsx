"use client";

import { useState } from "react";
import type { User } from "firebase/auth";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowUpRight, Asterisk, Bell, Camera, ChartColumn, Check, Crown, FilePenLine,
  Heart, Images, Plus, Settings,
} from "lucide-react";
import Link from "next/link";
import Image from "next/image";
import dynamic from "next/dynamic";
import { useRouter, useSearchParams } from "next/navigation";
import { isAuthSessionLoading, useAuth } from "@/features/auth/auth-provider";
import type { AppAccount } from "@/features/auth/account-api";
import { signInLink } from "@/features/auth/flow";
import { CreatorBilling } from "@/features/billing/membership";
import { avatarInitial } from "@/features/profile/avatar-initial";
import { getProfile, profileQueryKey } from "@/features/profile/profile-api";
import type { Profile } from "@/features/profile/profile-data";
import { draftsKey, listDrafts, type Draft } from "@/features/create-post/drafts";
import { readPending, storePending } from "@/features/create-post/recovery";
import { AccountSettings } from "./account-settings";
import { CreatePostForm } from "./create-post-form";
import { PendingView } from "./pending-post";
import { PendingDeletions } from "./pending-deletions";
import { EditProfileForm } from "./profile-editor/edit-profile-form";
import { EditProfilePicture } from "./profile-editor/edit-profile-picture";
import { StudioLibrary } from "./studio-library";
import { DraftList } from "./draft-list";
import { VerifyEmail } from "./verify-email";
import styles from "./page.module.css";

const StudioInsights = dynamic(() => import("./studio-insights"), {
  loading: () => <p role="status">Loading insights…</p>,
});

function StudioTitle() {
  return (
    <h1 className={styles.title}>
      Creator{" "}
      <span>
        Studio
        <svg aria-hidden="true" viewBox="0 0 210 15" fill="currentColor">
          <path d="M1 11C30 2 156-4 207 5L203 10C160 4 61 6 4 14Z" />
        </svg>
      </span>
    </h1>
  );
}

export function CreatorDashboard() {
  const { session } = useAuth();
  const params = useSearchParams();
  if (isAuthSessionLoading(session)) {
    return <main className={styles.loading} role="status" aria-label="Loading studio"><span /></main>;
  }
  if (session.status === "ready") {
    return <Studio key={session.account.profileId} account={session.account} user={session.firebaseUser} />;
  }

  const signedOut = session.status === "unauthenticated";
  const signIn = signInLink(params.get("create") === "1" ? "/me/?create=1" : "/me/");
  return (
    <main className={styles.welcome}>
      <div className={styles.intro}>
        <span className={styles.eyebrow}><Asterisk aria-hidden="true" size={24} strokeWidth={3} /> Orbit for creators</span>
        <StudioTitle />
        <p>Choose who sees your photos and short videos. Track likes and comments.</p>
        <ul>
          <li><Check size={17} /> Save drafts on this device</li>
          <li><Check size={17} /> Post publicly or just for followers</li>
          <li><Check size={17} /> Manage your profile and library</li>
        </ul>
        {session.status === "error" && <p role="alert">{session.message}</p>}
        <div className={styles.actions}>
          {signedOut && <Link className={styles.primary} href={signIn + "&mode=signup"}>Create account <ArrowUpRight size={18} /></Link>}
          <Link className={signedOut ? styles.button : styles.primary} href={signIn}>
            {signedOut ? "Sign in" : "Continue to account"}
          </Link>
        </div>
      </div>
      <div className={styles.showcase} aria-hidden="true">
        <figure className={styles.print}>
          <Image src="/editorial/06.webp" alt="" width={412} height={621} loading="eager" />
          <figcaption>Fig. 01 <span>In the studio</span></figcaption>
        </figure>
        <figure className={styles.swatch}>
          <Image src="/editorial/15.webp" alt="" width={333} height={504} loading="eager" />
          <figcaption>Fig. 02 <span>Detail</span></figcaption>
        </figure>
      </div>
    </main>
  );
}

type Panel = "settings" | "profile" | "photo" | "composer";
type Section = "library" | "drafts" | "insights" | "membership";

function Studio({ account, user }: { account: AppAccount; user: User }) {
  // This component mounts after Firebase confirms the viewer in the browser.
  const { username, profileId } = account;
  const { refreshAccount } = useAuth();
  const client = useQueryClient();
  const [emailVerified, setEmailVerified] = useState(user.emailVerified);
  const params = useSearchParams();
  const router = useRouter();
  const openFromNavigation = params.get("create") === "1";
  const [panel, setPanel] = useState<Panel | null>(null);
  const [section, setSection] = useState<Section>(() =>
    params.has("connect") ? "membership" : "library",
  );
  const [draft, setDraft] = useState<Draft>();
  const [pending, setPending] = useState(() => readPending(profileId));
  const composerOpen = openFromNavigation || panel === "composer";
  const profileQuery = useQuery({
    queryKey: profileQueryKey(username),
    queryFn: () => getProfile(username),
  });
  const drafts = useQuery({
    queryKey: draftsKey(profileId),
    queryFn: () => listDrafts(profileId),
    networkMode: "always",
    staleTime: 0,
    refetchOnWindowFocus: true,
  });
  const profile = profileQuery.data;
  const counts = profile?.counts;
  const displayName = profile?.displayName || account.displayName;
  const close = () => {
    if (openFromNavigation) router.replace("/me/", { scroll: false });
    setPanel(null);
    setDraft(undefined);
  };

  function showDrafts() {
    close();
    setSection("drafts");
  }

  function updated(next: Profile) {
    client.setQueryData(profileQueryKey(username), { ...next, counts: counts ?? next.counts });
    void client.invalidateQueries({ queryKey: ["feed"] });
    void refreshAccount();
    close();
  }

  function compose(selected?: Draft) {
    if (!pending && selected?.submission) {
      const resume = { postId: selected.submission.postId, draftId: selected.id, recovery: true };
      storePending(profileId, resume);
      setPending(resume);
    } else if (!pending) {
      setDraft(selected);
    }
    setPanel("composer");
  }

  return (
    <main className={styles.dashboard}>
      <header className={styles.header}>
        <StudioTitle />
        <div className={styles.actions}>
          <button className={styles.icon} aria-label="Account settings" onClick={() => setPanel("settings")}>
            <Settings size={20} />
          </button>
          <button className={styles.primary} onClick={() => compose()}>
            {pending ? "Post status" : <><Plus size={19} /> New post</>}
          </button>
        </div>
      </header>
      {!emailVerified && <VerifyEmail user={user} onVerified={() => setEmailVerified(true)} />}
      <PendingDeletions profileId={profileId} username={username} />
      <section className={styles.overview} aria-label="Your profile">
        <div className={styles.identity}>
          <button className={styles.avatar} disabled={!emailVerified} aria-label="Edit profile picture"
            title={emailVerified ? "Edit photo" : "Verify your email to change your photo"}
            onClick={() => setPanel("photo")}>
            {profile?.image?.url
              ? <Image src={profile.image.url} width={82} height={82} alt="" loading="eager" />
              : avatarInitial(displayName, username)}
            <span><Camera size={15} /></span>
          </button>
          <div className={styles.details}>
            <h2>{displayName}</h2>
            <a href={`/profiles/${username}/`}>@{username} <ArrowUpRight size={15} /></a>
            <div className={styles.links}>
              {profile && <button onClick={() => setPanel("profile")}>Edit profile</button>}
              <Link href="/activity/" prefetch={false}><Bell size={14} /> Activity</Link>
            </div>
          </div>
        </div>
        {profileQuery.isError || (!profile && !profileQuery.isPending) ? (
          <button className={styles.button} onClick={() => void profileQuery.refetch()}>Reload profile</button>
        ) : (
          <dl className={styles.stats}>
            <div><dt><Images size={16} /> Posts</dt><dd>{counts?.posts.toLocaleString() ?? "—"}{counts?.partial && "+"}</dd></div>
            <div><dt><Heart size={16} /> Likes</dt><dd>{counts?.likes ?? "—"}{counts?.partial && "+"}</dd></div>
          </dl>
        )}
      </section>

      {pending ? (
        <PendingView
          key={pending.postId}
          profileId={profileId}
          username={username}
          pending={pending}
          setPending={setPending}
          open={composerOpen}
          onOpen={() => setPanel("composer")}
          onClose={close}
          onSaved={showDrafts}
          onPublished={() => {
            close();
            setSection("library");
          }}
        />
      ) : composerOpen && (
        <CreatePostForm
          key={draft?.id ?? "new"}
          profileId={profileId}
          username={username}
          draft={draft}
          emailVerified={emailVerified}
          onPending={setPending}
          onClose={close}
          onSaved={showDrafts}
        />
      )}
      <div className={styles.tabs} role="group" aria-label="Studio sections">
        <button aria-pressed={section === "library"} onClick={() => setSection("library")}>
          <Images size={16} /> Posts
        </button>
        <button aria-pressed={section === "drafts"} onClick={() => setSection("drafts")}>
          <FilePenLine size={16} /> Drafts {!!drafts.data?.length && <span>{drafts.data.length}</span>}
        </button>
        <button aria-pressed={section === "insights"} onClick={() => setSection("insights")}>
          <ChartColumn size={16} /> Insights
        </button>
        <button aria-pressed={section === "membership"} onClick={() => setSection("membership")}>
          <Crown size={16} /> Memberships
        </button>
      </div>
      {section === "library" && <StudioLibrary username={username} onCreate={() => compose()} />}
      {section === "insights" && (
        <StudioInsights username={username} profileId={profileId} onCreate={() => compose()} />
      )}
      {section === "membership" && <CreatorBilling emailVerified={emailVerified} />}
      {section === "drafts" && (
        drafts.isError ? (
          <p role="alert" className={styles.empty}>Couldn’t read drafts. Allow storage in this browser and try again.
            <button className={styles.button} onClick={() => void drafts.refetch()}>Try again</button>
          </p>
        ) : drafts.isPending ? <p role="status">Loading drafts…</p> : (
          <DraftList drafts={drafts.data} onOpen={compose} blocked={Boolean(pending)} />
        )
      )}

      {panel === "profile" && profile && (
        <EditProfileForm bio={profile.bio} displayName={displayName} onClose={close} onUpdated={updated} />
      )}
      {panel === "photo" && <EditProfilePicture username={username} onClose={close} onUpdated={updated} />}
      {panel === "settings" && <AccountSettings onClose={close} />}
    </main>
  );
}

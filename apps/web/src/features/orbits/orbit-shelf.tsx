"use client";

import { useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { ArrowUpRight, ArrowRight, Check, Copy, Orbit as Planet, Pencil, Plus, X } from "lucide-react";
import { usernamePattern } from "@digital-content/core/profiles";
import { signInLink } from "@/features/auth/flow";
import { Modal } from "@/ui/modal";
import { getProfile, profileQueryKey } from "@/features/profile/profile-api";
import { collections, uniqueCreators, type Creator } from "@/features/discover/catalog";
import { Avatar } from "@/features/discover/creator";
import { editOrbit, fetchShelf, openOrbit, starters, themes, type Change, type Orbit } from "./orbit-api";
import { useOrbits } from "./use-orbits";
import { OrbitEditor } from "./orbit-editor";
import styles from "./orbits.module.css";

function Rings({ creators }: { creators: Creator[] }) {
  return (
    <div className={styles.rings} aria-hidden>
      <i /><i /><i />
      {creators.slice(0, 3).map((creator, index) => (
        <div key={creator.profileId}><Avatar creator={creator} size={[83, 55, 42][index]} /></div>
      ))}
    </div>
  );
}

function Cover({ orbit, people, action }: { orbit: Orbit; people: Creator[]; action: React.ReactNode }) {
  const creators = orbit.profileIds.flatMap(id => people.find(item => item.profileId === id) ?? []);
  return (
    <article className={styles.tile} data-theme={orbit.theme}>
      <Link className={styles.cover} href={openOrbit(orbit.orbitId)} aria-label={"Open " + orbit.title}>
        <Rings creators={creators} />
        <span className={styles.arrow}><ArrowUpRight size={20} /></span>
        <strong>{orbit.title}</strong>
      </Link>
      <div className={styles.foot}>
        <span>{creators.length} {creators.length === 1 ? "creator" : "creators"}</span>
        {action}
      </div>
    </article>
  );
}

export function OrbitShelf() {
  const { shelf, account, uid, key, waiting } = useOrbits();
  const params = useSearchParams();
  const original = params.get("original");
  const handle = params.get("add") ?? "";
  const remote = !!handle && usernamePattern.test(handle);
  const profile = useQuery({
    queryKey: profileQueryKey(handle), queryFn: ({ signal }) => getProfile(handle, { signal }),
    enabled: remote && !!account,
  });
  const extra = original ? collections.find(item => item.username === original) : remote && account ? profile.data : undefined;
  if (waiting) return <main className={styles.page}><p role="status">Loading orbits…</p></main>;
  if (!original && remote && account && profile.isLoading) {
    return <main className={styles.page}><p role="status">Finding creator…</p></main>;
  }
  return (
    <main className={styles.page}>
      <Workspace key={account?.userId ?? "guest"} uid={uid} queryKey={key} orbits={shelf.data?.orbits ?? []}
        profiles={shelf.data?.profiles ?? []} userId={account?.userId} target={extra ?? undefined}
        reload={() => void shelf.refetch()} unavailable={shelf.isError}>
        {remote && !account && <Link href={signInLink("/orbits/?add=" + handle)}>Sign in to add @{handle} to an orbit</Link>}
        {remote && account && !extra && <p role="status">{profile.isPending ? "Finding creator…" : "Creator unavailable."}</p>}
      </Workspace>
    </main>
  );
}

function Workspace({ queryKey, profiles, orbits, userId, uid, target, reload, unavailable, children }: {
  uid: string | null;
  queryKey: (string | null)[]; profiles: Creator[]; orbits: Orbit[]; userId?: string;
  target?: Creator; reload: () => void; unavailable: boolean; children: React.ReactNode;
}) {
  const client = useQueryClient();
  const router = useRouter();
  const [draft, setDraft] = useState<Orbit>();
  const [importing, setImporting] = useState(false);
  const submitting = useRef(false);
  const guest = useQuery({
    queryKey: ["orbits", null], enabled: !!userId,
    networkMode: "always",
    queryFn: ({ signal }) => fetchShelf(null, signal),
  });
  const people = uniqueCreators([...(target ? [target] : []), ...collections, ...profiles]);
  const slots = Array.from({ length: 8 }, (_, i) => String(i + 1));
  const slot = slots.find(id => !orbits.some(orbit => orbit.orbitId === id));
  const save = useMutation({
    gcTime: 0,
    mutationFn: (change: Change) => editOrbit(uid, change),
    onSuccess: async (_, { orbit }) => {
      await client.invalidateQueries({ queryKey });
      client.removeQueries({ queryKey: ["feed", userId ?? null, false, orbit.orbitId], type: "inactive" });
    },
  });

  function submit(change: Change) {
    // A second submit can arrive before useMutation renders its pending state.
    if (submitting.current) return;
    submitting.current = true;
    // Only the still-mounted workspace should refresh or navigate.
    save.mutate(change, {
      onSuccess: () => {
        setDraft(undefined);
        if (target && !change.remove && change.orbit.profileIds.includes(target.profileId)) {
          router.replace("/orbits/");
        }
      },
      onError: reload,
      onSettled: () => { submitting.current = false; },
    });
  }

  function edit(orbit?: Orbit, remix = false) {
    save.reset();
    // Keep the persisted lineup and revision together, even across refetches.
    if (orbit && !remix) setDraft(orbit);
    else if (slot) setDraft({
      orbitId: slot, title: orbit?.title ?? "", theme: orbit?.theme ?? themes[orbits.length % 4],
      profileIds: orbit?.profileIds ?? [],
    });
  }
  const own = [...orbits].sort((a,b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
  return (
    <>
      <header className={styles.heading}>
        <h1>Your orbits</h1>
        {slot && !unavailable && <button className={styles.primary} onClick={() => edit()}><Plus size={17} /> New orbit</button>}
      </header>
      <div className={styles.status}>
        {children}
        {unavailable && <p role="alert">Couldn’t load your orbits. <button onClick={reload}>Retry</button></p>}
        {target && <div className={styles.target}>
          <Avatar creator={target} size={34} />
          <span>Choose an orbit for <b>@{target.username}</b></span>
          <Link href="/orbits/" aria-label="Cancel adding creator"><X size={19} /></Link>
        </div>}
      </div>
      {own.length ? (
        <div className={styles.grid}>
          {own.map(orbit => {
            const included = target && orbit.profileIds.includes(target.profileId);
            const canAdd = !!target && !included && orbit.profileIds.length < 8;
            return <Cover key={orbit.orbitId} orbit={orbit} people={people} action={
              <button onClick={() => edit(orbit)} aria-label={(canAdd ? "Add to " : "Edit ") + orbit.title}>
                {canAdd ? <><Plus size={15} /> Add</> : included ? <><Check size={15} /> Included</> : <><Pencil size={14} /> Edit</>}
              </button>
            }/>;
          })}
        </div>
      ) : !unavailable && (
        <section className={styles.hero} data-theme="lunar">
          <Rings creators={[collections[4], collections[2], collections[1]]} />
          <div>
            <Planet size={25} />
            <h2>Make a feed of your own.</h2>
            <p>Choose up to eight creators. See their latest posts together, in order, whenever you want.</p>
            <button onClick={() => edit()}>Choose creators <ArrowRight size={17} /></button>
          </div>
        </section>
      )}
      {!userId && <p className={styles.note}>Guest orbits use Originals and stay on this device. <Link href={signInLink("/orbits/")}>Sign in for account feeds</Link></p>}
      {userId && slot && !!guest.data?.orbits.length && !unavailable && (
        <button className={styles.import} onClick={() => setImporting(true)}>
          <Copy size={16} /> Import a guest orbit from this device
        </button>
      )}
      {importing && guest.data && (
        <Modal title="Import a guest orbit" onClose={() => setImporting(false)}>
          <p className={styles.hint}>Choose one to review. Saving it creates a private copy in your account. The original stays on this device.</p>
          <div className={styles.importList}>
            {guest.data.orbits.map(item => (
              <button key={item.orbitId} onClick={() => { setImporting(false); edit(item, true); }}>
                <Planet size={18} /><span>{item.title}</span><ArrowRight size={17} />
              </button>
            ))}
          </div>
        </Modal>
      )}
      {!slot && <p className={styles.note}>You have eight orbits. Edit one to change your lineup.</p>}
      <h2 className={styles.sectionTitle}>From Orbit Originals</h2>
      <p className={styles.sub}>Try a collection, or remix it with your own picks.</p>
      <div className={styles.grid}>
        {starters.map(orbit => <Cover key={orbit.orbitId} orbit={orbit} people={people}
          action={slot && !unavailable && <button onClick={() => edit(orbit, true)} aria-label={"Remix " + orbit.title}><Copy size={15} /> Remix</button>} />)}
      </div>
      {draft && <OrbitEditor initial={draft} creators={people} target={target} userId={userId} busy={save.isPending}
        close={() => { if (!submitting.current) setDraft(undefined); }} error={save.error?.message} save={submit} />}
    </>
  );
}

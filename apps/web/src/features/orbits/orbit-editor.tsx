"use client";

import { useState } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { Check, Plus, Search, Trash2, X } from "lucide-react";
import { Modal } from "@/app/modal";
import { useAuth } from "@/features/auth/auth-provider";
import { getSubscriptionsPage, subscriptionsQueryKey } from "@/features/subscriptions/subscription-api";
import { collections, uniqueCreators, type Creator } from "@/features/discover/catalog";
import { useCreatorSearch } from "@/features/discover/use-creator-search";
import { Avatar } from "@/features/discover/creator";
import { themes, type Change, type Orbit } from "./orbit-api";
import styles from "./orbits.module.css";

type Props = {
  initial: Orbit;
  creators: Creator[];
  userId?: string;
  busy: boolean;
  error?: string;
  close: () => void;
  save: (change: Change) => void;
};

export function OrbitEditor({ initial, creators, userId, busy, close, error, save }: Props) {
  const { firebaseUser } = useAuth();
  const [title, setTitle] = useState(initial.title);
  const [theme, setTheme] = useState(initial.theme);
  const [selection, select] = useState(initial.profileIds);
  const [known, setKnown] = useState(creators);
  const [removing, setRemoving] = useState(false);
  const [term, setTerm] = useState("");
  const lookup = useCreatorSearch(userId ? term : "");
  const follows = useInfiniteQuery({
    queryKey: [...subscriptionsQueryKey, "orbit-picker", userId],
    initialPageParam: "",
    enabled: !!userId,
    queryFn: ({ pageParam, signal }) => getSubscriptionsPage(firebaseUser, pageParam, signal),
    getNextPageParam: (page, _pages, _cursor, previous) =>
      page.nextCursor && !previous.includes(page.nextCursor) ? page.nextCursor : undefined,
  });
  const q = term.trim().toLowerCase().replace(/^@/, "");
  const followed = follows.data?.pages.flatMap(page => page.profiles) ?? [];
  const choices = uniqueCreators([
    ...lookup.creators,
    ...[...followed, ...creators, ...collections].filter(p =>
      p.username.toLowerCase().includes(q) || p.displayName.toLowerCase().includes(q)),
  ]);
  const full = selection.length >= 8;
  const edit = Boolean(initial.revision);
  function toggle(id: string, creator?: Creator) {
    if (selection.includes(id)) select(selection.filter(value => value !== id));
    else if (!full && creator) {
      select([...selection, id]);
      setKnown(current => uniqueCreators([...current, creator]));
    }
  }
  return (
    <Modal title={edit ? "Edit orbit" : "New orbit"} onClose={() => !busy && close()}>
      {removing ? (
        <div className={styles.confirm}>
          <p>Delete “{initial.title}”? Your follows, memberships and saved posts will stay as they are.</p>
          {error && <p role="alert">{error}</p>}
          <div className={styles.toolbar}>
            <button type="button" onClick={() => setRemoving(false)} disabled={busy}>Keep orbit</button>
            <button type="button" className={styles.remove} onClick={() => save({ orbit: initial, remove: true })} disabled={busy}>Delete orbit</button>
          </div>
        </div>
      ) : (
        <form className={styles.editor} onSubmit={event => {
          event.preventDefault();
          if (title.trim() && selection.length && !busy) {
            save({ orbit: { ...initial, title: title.trim(), theme, profileIds: selection } });
          }
        }}>
          <input className={styles.titleInput} placeholder="Name your orbit" aria-label="Orbit name"
            value={title} onChange={event => setTitle(event.target.value)} maxLength={36} required />
          <div className={styles.toolbar}>
            <div className={styles.colors} role="group" aria-label="Orbit color">
              {themes.map(color => (
                <button type="button" key={color} data-theme={color} aria-label={color}
                  aria-pressed={theme === color} onClick={() => setTheme(color)}>
                  {theme === color && <Check size={16} strokeWidth={3} />}
                </button>
              ))}
            </div>
            <span>{selection.length} / 8 creators</span>
          </div>
          {selection.length > 0 && (
            <div className={styles.chosen}>
              {selection.map(id => {
                const p = known.find(creator => creator.profileId === id);
                return (
                  <button key={id} type="button" onClick={() => toggle(id)}
                    aria-label={"Remove " + (p?.displayName ?? "unavailable creator")}>
                    {p ? <Avatar creator={p} size={35} /> : "?"}<X size={13} />
                  </button>
                );
              })}
            </div>
          )}
          <label className={styles.search}><Search size={17} />
            <input type="search" aria-label="Find creators" autoComplete="off" autoCapitalize="none"
              placeholder={userId ? "Find creators by handle" : "Find Orbit Originals"}
              value={term} maxLength={32} onChange={event => setTerm(event.target.value)}
              onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); event.currentTarget.blur(); } }} />
          </label>
          <div className={styles.choices}>
            {choices.map(p => {
              const active = selection.includes(p.profileId);
              return (
                <button type="button" key={p.profileId} aria-pressed={active} disabled={full && !active}
                  onClick={() => toggle(p.profileId, p)}>
                  <Avatar creator={p} size={37} />
                  <span>{p.displayName}<small>@{p.username}{p.topic && " · Original"}</small></span>
                  {active ? <Check size={20} /> : <Plus size={18} />}
                </button>
              );
            })}
            {lookup.loading && <p role="status">Looking up creators…</p>}
            {lookup.error && <button type="button" onClick={lookup.retry}>Retry search</button>}
            {!lookup.loading && !choices.length && !lookup.error && <p>Try another name or handle.</p>}
            {lookup.more && !lookup.loading && <button type="button" onClick={lookup.loadMore}>More results</button>}
            {!q && follows.hasNextPage && <button type="button" disabled={follows.isFetching}
              onClick={() => void follows.fetchNextPage()}>More from Following</button>}
            {follows.isError && <button type="button" onClick={() => void follows.refetch()}>Retry Following</button>}
          </div>
          <p className={styles.hint}>{userId ? "Private to you. Your follows and memberships stay the same." : "Guest orbits stay on this device and use Originals only."}</p>
          {error && <p role="alert">{error}</p>}
          <div className={styles.toolbar} data-actions>
            {edit && <button type="button" className={styles.remove} aria-label="Remove orbit" onClick={() => setRemoving(true)}><Trash2 size={19} /></button>}
            <button type="button" onClick={close} disabled={busy}>Cancel</button>
            <button className={styles.primary} type="submit" disabled={!selection.length || !title.trim() || busy}>
              {busy ? "Saving…" : edit ? "Save changes" : "Create orbit"}
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}

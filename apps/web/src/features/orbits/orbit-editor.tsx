"use client";

import { useRef, useState, type KeyboardEvent } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { Check, Plus, Search, Trash2, X } from "lucide-react";
import { Modal } from "@/app/modal";
import { useAuth } from "@/features/auth/auth-provider";
import { getSubscriptionsPage, subscriptionsQueryKey } from "@/features/subscriptions/subscription-api";
import { uniqueCreators, type Creator } from "@/features/discover/catalog";
import { useCreatorSearch } from "@/features/discover/use-creator-search";
import { Avatar } from "@/features/discover/creator";
import { themes, type Change, type Orbit } from "./orbit-api";
import { useEditorViewport } from "./use-editor-viewport";
import styles from "./orbits.module.css";

type Props = {
  initial: Orbit;
  creators: Creator[];
  target?: Creator;
  userId?: string;
  busy: boolean;
  error?: string;
  close: () => void;
  save: (change: Change) => void;
};

function finishTyping(event: KeyboardEvent<HTMLInputElement>) {
  if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
  event.preventDefault();
  event.currentTarget.blur();
}

export function OrbitEditor({ initial, creators, target, userId, busy, close, error, save }: Props) {
  const { firebaseUser } = useAuth();
  const [title, setTitle] = useState(initial.title);
  const [theme, setTheme] = useState(initial.theme);
  const [selection, select] = useState(() => {
    const ids = new Set(initial.profileIds);
    if (target && ids.size < 8) ids.add(target.profileId);
    return [...ids];
  });
  const [known, setKnown] = useState(creators);
  const [removing, setRemoving] = useState(false);
  const [term, setTerm] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const keepTyping = useRef(false);
  const { form, needsRoom } = useEditorViewport(removing);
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
  // Append asynchronous results below the rows that are already tappable.
  const local = [...creators, ...followed].filter(p =>
    p.username.toLowerCase().includes(q) || p.displayName.toLowerCase().includes(q));
  const choices = uniqueCreators([...local, ...lookup.creators]);
  const full = selection.length >= 8;
  const edit = Boolean(initial.revision);
  const name = title.trim();
  const chosen = selection.map(id => ({ id, creator: known.find(p => p.profileId === id) }));
  const missing = chosen.some(item => !item.creator);
  // Order determines the cover. An incoming creator is a change, even before
  // the first tap, whereas search terms and surrounding whitespace are not.
  const changed = !edit || name !== initial.title.trim() || theme !== initial.theme ||
    selection.length !== initial.profileIds.length || selection.some((id, index) => id !== initial.profileIds[index]);
  const canSave = changed && !busy && !missing && name.length > 0 && selection.length > 0;
  function toggle(id: string, creator?: Creator) {
    if (creator) setKnown(current => uniqueCreators([...current, creator]));
    select(current => {
      if (current.includes(id)) return current.filter(value => value !== id);
      return creator && current.length < 8 ? [...current, id] : current;
    });
  }
  const needsSlot = target && full && !selection.includes(target.profileId);
  const guidance = needsRoom ? "Rotate to portrait for more typing space."
    : missing ? "Remove unavailable creators marked ? before saving."
    : needsSlot ? "Remove a creator to add @" + target.username + "." : "";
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
        <form ref={form} aria-busy={busy} onSubmit={event => {
          event.preventDefault();
          if (canSave) save({ orbit: { ...initial, title: name, theme, profileIds: selection } });
        }}>
          <fieldset className={styles.editor} disabled={busy}>
            <input className={styles.titleInput} placeholder="Name your orbit" aria-label="Orbit name" enterKeyHint="done"
              onKeyDown={finishTyping}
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
              <span aria-live="polite">{selection.length} / 8 creators</span>
            </div>
            <div className={styles.chosen} role="group" aria-label="Selected creators">
              {!selection.length && <span>Pick up to eight creators below</span>}
              {chosen.map(({ id, creator }) => (
                <button key={id} type="button" onClick={() => toggle(id)}
                  aria-label={"Remove " + (creator?.displayName ?? "unavailable creator")}>
                  {creator ? <Avatar creator={creator} size={35} /> : "?"}<X size={13} />
                </button>
              ))}
            </div>
            <div className={styles.search}><Search size={17} aria-hidden />
              <input ref={search} type="search" aria-label="Find creators" autoComplete="off" autoCapitalize="none"
                autoCorrect="off" spellCheck={false} enterKeyHint="done"
                placeholder={userId ? "Find creators by handle" : "Find Orbit Originals"}
                value={term} maxLength={32} onChange={event => setTerm(event.target.value)}
                onKeyDown={finishTyping} />
              {term && <button type="button" aria-label="Clear creator search"
                onPointerDown={event => event.preventDefault()}
                onClick={() => { setTerm(""); search.current?.focus({ preventScroll: true }); }}>
                <X size={18} />
              </button>}
            </div>
            <div key={q} className={styles.choices}>
              {choices.map(p => {
                const active = selection.includes(p.profileId);
                return (
                  <button type="button" key={p.profileId} aria-pressed={active} disabled={full && !active}
                    onPointerDown={event => {
                      keepTyping.current = document.activeElement === search.current;
                      if (keepTyping.current) event.preventDefault();
                    }}
                    onClick={event => {
                      toggle(p.profileId, p);
                      // Safari can blur search between pointerdown and click.
                      // Leave keyboard and assistive activations on the row.
                      if (keepTyping.current && event.detail > 0) search.current?.focus({ preventScroll: true });
                    }}
                  >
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
            <p role="status" className={styles.hint} data-guidance={!!guidance}>
              {guidance || (userId ? "Private to you. Your follows and memberships stay the same." : "Guest orbits stay on this device and use Originals only.")}
            </p>
            {error && <p role="alert">{error}</p>}
            <div className={styles.toolbar} data-actions>
              {edit && <button type="button" className={styles.remove} aria-label="Remove orbit" onClick={() => setRemoving(true)}><Trash2 size={19} /></button>}
              <button type="button" onClick={close}>Cancel</button>
              <button className={styles.primary} type="submit" disabled={!canSave}>
                {busy ? "Saving…" : edit ? "Save changes" : "Create orbit"}
              </button>
            </div>
          </fieldset>
        </form>
      )}
    </Modal>
  );
}

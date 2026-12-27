"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Plus } from "lucide-react";
import { useRouter } from "next/navigation";
import { isAuthSessionLoading, useAuth } from "@/features/auth/auth-provider";
import { signInLink } from "@/features/auth/flow";
import { SupportButton } from "@/features/billing/membership";
import { postDetailQueryRoot, postsPageKey, revokePostAccess } from "@/features/profile/post-cache";
import { postLink } from "@/features/social/editorial";
import {
  getProfileSubscription,
  profileSubscriptionQueryKey,
  subscriptionsQueryKey,
  updateProfileSubscription,
} from "./subscription-api";
import styles from "./profile-subscription-button.module.css";

type ProfileSubscriptionButtonProps = {
  profileId: string;
  username: string;
  /** The locked post that prompted the viewer to follow or join. */
  postId?: string;
  only?: "follow" | "support";
  compact?: boolean;
  /** The paged Following list already knows the viewer follows this account. */
  onUnfollow?: (profileId: string) => void;
};

export function ProfileSubscriptionButton({
  profileId,
  username,
  postId,
  only,
  compact,
  onUnfollow,
}: ProfileSubscriptionButtonProps) {
  const { account, session, firebaseUser } = useAuth();
  const queryClient = useQueryClient();
  const router = useRouter();
  const isOwnProfile = account?.profileId === profileId;
  const showFollow = only !== "support";
  const queryKey = [...profileSubscriptionQueryKey(profileId), account?.userId];
  const subscription = useQuery({
    enabled: Boolean(account && showFollow && !isOwnProfile && !onUnfollow),
    queryKey,
    queryFn: ({ signal }) => getProfileSubscription(firebaseUser, profileId, signal),
    initialData: onUnfollow ? true : undefined,
  });
  const update = useMutation({
    // This button stays mounted on public profiles during sign-out. A new
    // account needs its own mutation state even if the old request is pending.
    mutationKey: [...queryKey, "change"],
    mutationFn: (subscribe: boolean) => updateProfileSubscription(firebaseUser, profileId, subscribe),
    onSuccess: (subscribed) => {
      if (!account) return;
      queryClient.setQueryData(queryKey, subscribed);
      if (!subscribed) {
        revokePostAccess(queryClient, username, account.userId, { kind: "unfollow", profileId });
        onUnfollow?.(profileId);
      }
      void queryClient.invalidateQueries({
        queryKey: subscriptionsQueryKey,
        refetchType: onUnfollow ? "none" : "active",
      });
      for (const filter of [
        { queryKey: postsPageKey(username, account.userId) },
        {
          queryKey: [...postDetailQueryRoot, username],
          predicate: ({ queryKey }: { queryKey: readonly unknown[] }) => queryKey.at(-1) === account.userId,
        },
        { queryKey: ["social", account.userId] },
        { queryKey: ["feed", account.userId] },
      ]) {
        if (!subscribed) queryClient.removeQueries({ ...filter, type: "inactive" });
        void queryClient.invalidateQueries(filter);
      }
    },
  });

  if (isOwnProfile) return null;
  const loading = isAuthSessionLoading(session) ||
    Boolean(account && showFollow && subscription.isPending);
  const subscribed = account && (onUnfollow ? true : subscription.data);
  const retry = account && subscription.isError && subscription.data === undefined;
  const showSignIn = !account && only === "support";

  function handleClick() {
    if (!account) {
      // The feed URL doesn't identify the selected post. Return to its lock,
      // or to the creator's Follow button when there is no lock.
      const destination = postId ? postLink(username, postId) : `/profiles/${encodeURIComponent(username)}/`;
      router.push(signInLink(destination));
    } else if (retry) {
      void subscription.refetch();
    } else {
      update.mutate(!subscribed);
    }
  }

  return (
    <div className={styles.action} data-compact={compact || undefined}>
      {loading ? (
        <span className={styles.placeholder} aria-label="Checking subscription" role="status" />
      ) : (
        <>
          {(showFollow || showSignIn) && (
            <button
              aria-pressed={subscribed ?? undefined}
              title={subscribed ? `Unfollow @${username}` : undefined}
              className={subscribed || retry ? styles.subscribed : styles.subscribe}
              disabled={update.isPending}
              onClick={handleClick}
              type="button"
            >
              {retry ? "Retry" : showSignIn ? "Sign in to join" :
                subscribed ? <><Check size={15} aria-hidden />Following</> :
                  <><Plus size={15} aria-hidden />Follow</>}
            </button>
          )}
          {account && only !== "follow" && (
            <SupportButton
              key={account.userId + ":" + profileId}
              account={account}
              creator={{ profileId, username }}
              showUnavailable={only === "support"}
            />
          )}
        </>
      )}
      {update.isError && <p role="alert">Couldn’t update. Try again.</p>}
    </div>
  );
}

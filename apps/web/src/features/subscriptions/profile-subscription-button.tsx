"use client";

import { SupportButton } from "@/features/billing/membership";
import { useParams, usePathname } from "next/navigation";
import { signInLink } from "@/features/auth/flow";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import {
  isAuthSessionLoading,
  isAuthSessionReady,
  useAuth,
} from "@/features/auth/auth-provider";
import {
  getProfileSubscription,
  profileSubscriptionQueryKey,
  subscriptionsQueryKey,
  updateProfileSubscription,
} from "./subscription-api";
import styles from "./profile-subscription-button.module.css";

type ProfileSubscriptionButtonProps = {
  profileId: string;
};

export function ProfileSubscriptionButton({
  profileId,
}: ProfileSubscriptionButtonProps) {
  const { username } = useParams<{ username: string }>();
  const pathname = usePathname();
  const auth = useAuth();
  const queryClient = useQueryClient();
  const router = useRouter();
  const isAccountReady = isAuthSessionReady(auth.session);
  const isOwnProfile = auth.account?.profileId === profileId;
  const subscriptionQuery = useQuery({
    enabled: isAccountReady && !isOwnProfile,
    queryKey: profileSubscriptionQueryKey(profileId),
    queryFn: () => getProfileSubscription(profileId),
  });
  const subscriptionMutation = useMutation({
    mutationFn: updateProfileSubscription,
    onSuccess: (subscribed) => {
      queryClient.setQueryData(
        profileSubscriptionQueryKey(profileId),
        subscribed,
      );
      void queryClient.invalidateQueries({
        queryKey: subscriptionsQueryKey,
      });
    },
  });

  if (isOwnProfile) {
    return null;
  }

  const isLoading =
    isAuthSessionLoading(auth.session) ||
    (isAccountReady && subscriptionQuery.isPending);
  if (isLoading) {
    return (
      <span
        aria-label="Checking subscription"
        className={styles.placeholder}
        role="status"
      />
    );
  }

  const isSubscribed = isAccountReady ? subscriptionQuery.data : undefined;
  const needsRetry = isAccountReady && isSubscribed === undefined;
  const error =
    subscriptionMutation.error instanceof Error
      ? subscriptionMutation.error.message
      : subscriptionQuery.error instanceof Error
        ? subscriptionQuery.error.message
        : "";

  function handleClick() {
    if (!isAccountReady) {
      router.push(signInLink(pathname));
      return;
    }

    if (needsRetry) {
      void subscriptionQuery.refetch();
      return;
    }

    subscriptionMutation.mutate({
      profileId,
      subscribe: !isSubscribed,
    });
  }

  return (
    <div className={styles.action}>
      <button
        aria-pressed={isSubscribed}
        className={
          isSubscribed || needsRetry ? styles.subscribed : styles.subscribe
        }
        disabled={subscriptionMutation.isPending}
        onClick={handleClick}
        type="button"
      >
        {needsRetry
          ? "Retry"
          : subscriptionMutation.isPending
            ? "Updating…"
            : isSubscribed
              ? "Subscribed"
              : "Subscribe free"}
      </button>
      {auth.account && (
        <SupportButton
          key={auth.account.userId + ":" + profileId}
          account={auth.account}
          creator={{ profileId, username }}
        />
      )}
      {error ? <p role="alert">{error}</p> : null}
    </div>
  );
}

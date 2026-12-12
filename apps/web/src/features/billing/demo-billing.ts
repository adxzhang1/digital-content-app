// This simulator has no authority over paid content or real transactions.
// Keep demo records separate from the free subscription API.
export const plan = {
  unitAmount: 500,
  currency: "usd",
  interval: "month",
} as const;

export type Creator = { profileId: string; username: string };
type Member = { userId: string; profileId: string };
export type Membership = {
  id: string;
  creator: Creator;
  startedAt: number;
  cancelAt: number | null;
};
type Checkout = {
  id: string;
  mode: "subscription";
  clientReferenceId: string;
  creator: Creator;
  price: typeof plan;
  expiresAt: number;
};
export type BillingAction =
  | { type: "checkout"; session: Checkout; outcome: "approved" | "declined" }
  | { type: "cancel" | "resume"; id: string };

export function beginCheckout(
  member: Member,
  creator: Creator,
  now = Date.now(),
): Checkout {
  if (!creator.profileId || member.profileId === creator.profileId) {
    throw new Error("Choose another creator to support.");
  }
  return {
    id: "demo_" + crypto.getRandomValues(new Uint32Array(4)).join("-"),
    mode: "subscription",
    clientReferenceId: member.userId,
    creator,
    price: plan,
    expiresAt: now + 30 * 60_000,
  };
}

// Keep the original billing day across short months, including leap years.
export function periodEnd(startedAt: number, now: number) {
  const anchor = new Date(startedAt);
  const current = new Date(Math.max(startedAt, now));
  function anniversary(offset: number) {
    const date = new Date(startedAt);
    date.setUTCFullYear(
      current.getUTCFullYear(),
      current.getUTCMonth() + offset + 1,
      0,
    );
    date.setUTCDate(Math.min(date.getUTCDate(), anchor.getUTCDate()));
    return date.getTime();
  }
  const thisMonth = anniversary(0);
  return thisMonth > now ? thisMonth : anniversary(1);
}

export function isActive(record: Membership, now: number) {
  return record.cancelAt === null || record.cancelAt > now;
}

export function demoBilling(
  storage: Pick<Storage, "getItem" | "setItem">,
  member: Member,
) {
  const key = "digital-content:stripe-demo:v1:" + member.userId;

  function list(): Membership[] {
    try {
      const records: Membership[] = JSON.parse(storage.getItem(key) ?? "[]");
      if (
        !Array.isArray(records) ||
        records.some(
          (record) =>
            typeof record.id !== "string" ||
            !record.id.startsWith("demo_") ||
            typeof record.creator?.profileId !== "string" ||
            typeof record.creator.username !== "string" ||
            !Number.isFinite(record.startedAt) ||
            !Number.isFinite(new Date(record.startedAt).getTime()) ||
            !(
              record.cancelAt === null ||
              (Number.isFinite(record.cancelAt) &&
                Number.isFinite(new Date(record.cancelAt).getTime()))
            ),
        )
      )
        throw new Error();
      return records;
    } catch {
      throw new Error("Couldn’t read demo memberships in this browser.");
    }
  }

  function submit(action: BillingAction, now = Date.now()): Membership[] {
    const records = list();
    if (action.type === "checkout") {
      const { session } = action;
      if (
        session.clientReferenceId !== member.userId ||
        session.creator.profileId === member.profileId
      ) {
        throw new Error("Sign in again to start a new checkout.");
      }
      if (records.some((item) => item.id === session.id)) return records;
      if (session.expiresAt <= now)
        throw new Error("Checkout expired. Close this window and start again.");
      if (
        records.some(
          (item) =>
            item.creator.profileId === session.creator.profileId &&
            isActive(item, now),
        )
      ) {
        throw new Error("You already have a membership with this creator.");
      }
      if (action.outcome !== "approved") {
        throw new Error(
          "The demo card was declined. Choose the approval card to try again.",
        );
      }
      records.unshift({
        id: session.id,
        creator: session.creator,
        startedAt: now,
        cancelAt: null,
      });
    } else {
      const record = records.find((item) => item.id === action.id);
      if (!record || !isActive(record, now))
        throw new Error(
          "This membership has ended. Start a new checkout to rejoin.",
        );
      record.cancelAt =
        action.type === "cancel" ? periodEnd(record.startedAt, now) : null;
    }
    try {
      storage.setItem(key, JSON.stringify(records));
    } catch {
      throw new Error(
        "Couldn’t save changes. Check browser storage and try again.",
      );
    }
    return records;
  }
  return { list, submit };
}

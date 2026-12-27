import { membershipPrompt } from "@/features/billing/billing";
import type { ProfilePostSummary } from "./profile-data";

export function accessPrompt(
  post: Pick<ProfilePostSummary, "visibility" | "membershipPlan">,
  creator: string,
  signedIn: boolean,
) {
  switch (post.visibility) {
    case "MEMBERS":
      return signedIn
        ? `This post is exclusive to ${creator}’s members.`
        : membershipPrompt(post.membershipPlan);
    case "FOLLOWERS":
      return `Follow ${creator} for free to see this post.`;
    default:
      return "This post is only visible to signed-in viewers.";
  }
}

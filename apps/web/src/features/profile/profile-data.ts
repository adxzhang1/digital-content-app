import type { MembershipPlan } from "@/features/billing/billing";

export type ProfilePicture = {
  imageId: string;
  url?: string;
  width: number;
  height: number;
};

export type Profile = {
  profileId: string;
  userId?: string;
  username: string;
  displayName: string;
  bio: string;
  image?: ProfilePicture;
  counts: {
    posts: number;
    likes: string;
    partial?: boolean;
  };
};

export type ProfilePostMedia = {
  mediaId: string;
  position: number;
  type: string;
  url?: string;
  sources?: {
    hls?: {
      url?: string;
      renditions?: {
        [name: string]: {
          width?: number;
          height?: number;
        };
      };
    };
  };
  width: number;
  height: number;
};

export type PostVisibility = "PUBLIC" | "FOLLOWERS" | "MEMBERS" | "SIGNED_IN";

export type ProfilePostSummary = {
  postId: string;
  profileId: string;
  caption: string;
  publicPreview?: string;
  membershipPlan?: MembershipPlan | null;
  status: string;
  thumbnail: ProfilePostMedia | null;
  mediaCount: number;
  createdAt: string;
  likeCount: number;
  commentCount?: number;
  visibility?: PostVisibility;
  locked?: boolean;
  // Keep the post hidden pending a fresh access check after a lost
  // membership (a separate follow may still apply) or rejected discussion.
  checkFollowerAccess?: boolean;
};

export type ProfilePostDetail = Omit<ProfilePostSummary, "thumbnail"> & {
  liked: boolean;
  media: ProfilePostMedia[];
  updatedAt?: string;
};

// A public preview is chosen independently by the creator. Never derive one
// from a private caption, even when the client still has an older response.
export function postHeadline(post: Pick<ProfilePostSummary, "caption" | "publicPreview" | "locked" | "visibility">) {
  if (!post.locked) return post.caption;
  if (post.visibility !== "MEMBERS" && post.visibility !== "FOLLOWERS") return "";
  return post.publicPreview?.trim() ?? "";
}

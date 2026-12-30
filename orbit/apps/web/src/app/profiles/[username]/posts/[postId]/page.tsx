import { profileViewport } from "../../../profile-viewport";
import { PostFeedPage } from "./post-feed-page";

export const viewport = { ...profileViewport, themeColor: "#1d1924" };

export function generateStaticParams() {
  return [{ username: "view", postId: "view" }];
}

export default function Page() {
  return <PostFeedPage />;
}

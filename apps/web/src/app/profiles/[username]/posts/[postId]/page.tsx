import { profileViewport } from "../../../profile-viewport";
import { PostFeedPage } from "./post-feed-page";

export const viewport = { ...profileViewport, themeColor: "#000000" };

export function generateStaticParams() {
  return [{ username: "view", postId: "view" }];
}

export default function Page() {
  return <PostFeedPage />;
}

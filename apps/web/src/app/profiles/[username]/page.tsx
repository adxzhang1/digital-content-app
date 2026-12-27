import { profileViewport } from "../profile-viewport";
import { ProfilePage } from "./profile-page";

export const viewport = profileViewport;

export function generateStaticParams() {
  return [{ username: "view" }];
}

export default function Page() {
  return <ProfilePage />;
}

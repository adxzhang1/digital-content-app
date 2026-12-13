import { ProfileLayout } from "../profiles/profile-layout";
import { profileViewport } from "../profiles/profile-viewport";
import { CreatorDashboard } from "./creator-dashboard";

export const viewport = profileViewport;

export default function MePage() {
  return (
    <ProfileLayout>
      <CreatorDashboard />
    </ProfileLayout>
  );
}

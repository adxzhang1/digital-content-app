import { Suspense } from "react";
import { CreatorDashboard } from "./creator-dashboard";

export const metadata = {
  title: "Creator Studio",
  robots: { index: false, follow: false },
};

export default function MePage() {
  return (
    <Suspense fallback={<p role="status">Loading studio…</p>}>
      <CreatorDashboard />
    </Suspense>
  );
}

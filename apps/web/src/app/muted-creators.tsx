import { useState } from "react";
import { ArrowLeft, VolumeX } from "lucide-react";
import { useAuth } from "@/features/auth/auth-provider";
import { useMutedCreators } from "@/features/social/muted-creators";
import styles from "./navigation.module.css";

export function MutedCreators({ back }: { back: () => void }) {
  const { account } = useAuth();
  const { muted, unmute } = useMutedCreators(account?.userId);
  const [error, setError] = useState(false);
  return (
    <div className={styles.muted}>
      <button type="button" onClick={back}><ArrowLeft size={16} /> More on Orbit</button>
      <p>Muting hides a creator’s posts in Spotlight and Following on this device.
        You can still open their profile, saved work and posts in your orbits.
        Your follows and memberships stay the same.</p>
      {!muted.size && (
        <div className={styles.none} role="status">
          <VolumeX size={27} />
          <strong>No muted creators</strong>
          <p>To mute someone, open the three-dot menu on a post.</p>
        </div>
      )}
      {error && <p role="alert">Couldn’t save changes. Check that browser storage is available.</p>}
      {Array.from(muted, ([id, username]) => (
        <div key={id} className={styles.person}>
          <span>@{username}</span>
          <button type="button" aria-label={"Unmute @" + username} onClick={() => {
            try {
              unmute(id);
              setError(false);
            } catch {
              setError(true);
            }
          }}>Unmute</button>
        </div>
      ))}
    </div>
  );
}

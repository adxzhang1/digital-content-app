import Link from "next/link";
import { Aperture, Eye, LockKeyhole, ShieldCheck, UsersRound } from "lucide-react";
import styles from "./about.module.css";

export const metadata = { title: "About Orbit" };

export default function About() {
  return (
    <main className={styles.page}>
      <h1>About Orbit</h1>
      <p>Discover a creator’s work, follow for free or join a membership for exclusive posts.</p>
      <nav>
        <Link href="/explore/">Explore creators</Link>
        <Link href="/me/">Open Creator Studio</Link>
      </nav>
      <section>
        <h2>Who can see a post?</h2>
        <h3><Eye />Public</h3>
        <p>Anyone can see the media and caption, including visitors without an account.</p>
        <h3><UsersRound />Followers</h3>
        <p>Following is free. Followers and paying members can see these posts. Anyone can follow a creator.</p>
        <h3><LockKeyhole />Members</h3>
        <p>Only the creator and active paid members can open these posts. When memberships are available, checkout and subscription management happen on Stripe.</p>
        <p>For restricted posts, visitors can still see who published, the date, the audience and a lock. Sharing a post link doesn’t grant access. Media links already issued to viewers can work until they expire, and viewers can keep copies.</p>
      </section>
      <section id="originals">
        <h2><Aperture />Orbit Originals</h2>
        <p>These sample galleries feature fictional creators and AI-generated images. You can try following a gallery, liking a photo or saving a private note. Those actions stay in this browser, separate from interactions with real creators. You can’t buy memberships for sample galleries.</p>
      </section>
      <section id="community">
        <h2><ShieldCheck />Community guidelines</h2>
        <p>Share only work you have the right to publish. Get permission from anyone shown. Keep private information private.</p>
        <p>Do not post sexual or exploitative content, harassment, threats, hate speech, scams or spam. Do not impersonate others or distribute another creator’s restricted material.</p>
        <p>Open the three-dot menu on a creator post and select <strong>Report post</strong> to send a report for review. Creators can remove comments on their own posts.</p>
      </section>
      <section id="privacy">
        <h2>Privacy and storage</h2>
        <p>Firebase handles sign-in. Orbit stores account identifiers, your email, profile, uploads and activity on AWS. Your name, handle, profile photo and bio are public. People with access to a post can read comments and see who wrote them.</p>
        <p>Saved creator posts are tied to your account. Drafts stay in the browser on the device where you saved them. Clearing site data also removes your drafts and Orbit Originals activity.</p>
        <p>Removing a post from your profile hides it. To delete its stored media, select permanent removal when deleting in Creator Studio. Previously downloaded copies are outside Orbit’s control.</p>
      </section>
    </main>
  );
}

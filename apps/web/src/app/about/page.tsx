import Image from "next/image";
import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import styles from "./about.module.css";

export const metadata = { title: "About" };

const chapters = [
  ["audiences", "Post audiences"],
  ["orbits", "Private orbits"],
  ["originals", "Orbit Originals"],
  ["community", "Community guidelines"],
  ["privacy", "Privacy and storage"],
];

export default function About() {
  return (
    <main className={styles.page}>
      <header className={styles.intro}>
        <div>
          <h1>About Orbit</h1>
          <p>
            Follow an artist from the first brushstroke to the finished piece.
            Creators share photos and videos for everyone, for followers or
            just for members.
          </p>
          <div className={styles.actions}>
            <Link href="/explore/">Explore creators <ArrowUpRight size={17} aria-hidden /></Link>
            <Link href="/me/">Open Creator Studio <ArrowUpRight size={17} aria-hidden /></Link>
          </div>
        </div>
        <div className={styles.photos} aria-hidden>
          <Image src="/editorial/12.webp" width={333} height={504} alt="" />
          <Image src="/editorial/06.webp" width={412} height={621} alt="" />
          <Image src="/editorial/16.webp" width={333} height={504} alt="" />
        </div>
      </header>
      <div className={styles.guide}>
        <nav aria-label="On this page">
          {chapters.map(([id, label], i) => (
            <a key={id} href={`#${id}`}>
              <span aria-hidden>0{i + 1}</span> {label}
            </a>
          ))}
        </nav>
        <div>
          <section id="audiences">
            <h2>Who can see a post?</h2>
            <p>Choose an audience for each post in Creator Studio.</p>
            <dl>
              <dt>Public</dt>
              <dd>Anyone can see the caption and media, even without an account.</dd>
              <dt>Followers</dt>
              <dd>Followers and paying members can open the post. Anyone with an account can follow for free.</dd>
              <dt>Members</dt>
              <dd>Only the creator and active paid members can open the post. Where memberships are available, Stripe handles checkout and subscription management.</dd>
            </dl>
            <p>
              Other people can still see the author, date, audience and a lock.
              If you add a public preview to a restricted post, anyone can read that line.
              An authorized moderator can inspect reported content.
              Sharing the post link won’t unlock it. Direct media links can work
              until they expire, and viewers can keep copies.
            </p>
          </section>
          <section id="orbits">
            <h2>Private orbits</h2>
            <p>
              Bring up to eight creators together in one feed. Try a list of
              photographers for weekend inspiration or a few artists whose
              studio work you follow. You can keep up to eight private orbits.
            </p>
            <p>
              Guest orbits use Orbit Originals and stay in this browser on this
              device. Signing in won’t import them automatically. To copy one
              to your account, open <Link href="/orbits/">Your orbits</Link>, choose
              <strong> Import a guest orbit from this device</strong>, review
              the list and save it. The original stays in this browser.
            </p>
          </section>
          <section id="originals">
            <h2>Orbit Originals</h2>
            <p>
              These sample galleries feature fictional creators and AI-generated
              images. Try following a gallery, liking or saving a photo, or
              leaving a note. These actions stay in this browser.
              Sample galleries don’t sell memberships.
            </p>
            <p>
              Anyone using this browser can see guest saves. While signed
              out, they can also read guest notes. In <Link href="/saved/">Saved</Link>,
              choose <strong>Import guest Originals</strong> to copy only your own
              saves and follows in this browser. Likes and notes stay separate.
            </p>
          </section>
          <section id="community">
            <h2>Community guidelines</h2>
            <p>
              Share only work you have the right to publish. Get permission
              from anyone shown. Keep private information private.
            </p>
            <p>
              Do not post sexual or exploitative content, harassment, threats,
              hate speech, scams or spam. Do not impersonate others or
              distribute another creator’s restricted material.
            </p>
            <p>
              To flag a creator’s post for review, open the three-dot menu on
              the post and select <strong>Report post</strong>. For a public line on a
              locked post, choose <strong>Report preview</strong>. Use the flag
              beside a comment to report it separately. Creators can remove
              comments on their own posts. If you lose access to a post and
              need help removing your own comment, send the post link or
              creator’s handle to <Link href="/help/?category=SAFETY">Safety and privacy</Link>.
            </p>
            <p>
              To appeal a decision, open <Link href="/activity/?notices=1">Activity → Notices</Link>.
              {" "}Choose <strong>Appeal decision</strong>, then <strong>Insert case ID</strong> or
              paste a copy from the notice. Explain why you want a review.
              Without a notice, you can still <Link href="/help/?category=APPEAL">request a review</Link>.
              {" "}Include the approximate date, what changed and a post link if available.
            </p>
          </section>
          <section id="privacy">
            <h2>Privacy and storage</h2>
            <p>
              Firebase handles sign-in. Orbit stores account identifiers,
              your email, profile, uploads and activity on AWS. Your name,
              handle, profile photo and bio are public. People with access
              to a post can read comments and see who wrote them.
            </p>
            <h3>Location in photos and videos</h3>
            <p>
              Original files can include the location where you took a photo or video.
              To keep it private, remove it before uploading a post or profile picture.
              Turn off <strong>Location</strong> in your photo app’s sharing options
              if available, or upload a copy without location data.
            </p>
            <h3>Your account</h3>
            <p>
              Sign in on another device to see your saved creator posts and
              private account orbits.
              Your <Link href="/activity/">Activity</Link> inbox shows notifications
              about follows, likes, comments and moderation decisions for up to 60 days. The underlying
              follows, likes and comments can last longer.
            </p>
            <h3>Help and account closure</h3>
            <p>
              Use <Link href="/help/">Help &amp; support</Link> for a private
              conversation with the support team. Check the same page for
              replies. Messages expire 90 days after the last update.
              Withdrawing an open request clears its messages.
            </p>
            <p>
              You can <Link href="/help/?category=CLOSURE">request account closure</Link>
              {" "}for manual review. A request leaves your data and billing unchanged.
              Manage renewals in <Link href="/me/subscriptions/">Memberships</Link>.
            </p>
            <h3>On this device</h3>
            <p>
              Creator Studio saves drafts, including attached photos and videos,
              only in this browser. Signing out leaves them here. Return to
              the same browser and account to finish a draft. Clearing site
              data removes drafts, guest orbits and Orbit
              Originals activity.
            </p>
            <p>
              Choose <strong>Mute</strong> in a post’s three-dot menu to hide
              that creator from Spotlight and Following on this device. You
              can still open their work directly. Muting keeps your current
              follows and memberships. Open <strong>More</strong> and choose
              <strong> Muted creators</strong> to undo it.
            </p>
            <h3>Removing a post</h3>
            <p>
              Deleting a post in Creator Studio hides it from your profile and
              feeds. To remove stored media too, select <strong>Also delete the
              media files permanently</strong>. Cached previews and previously
              downloaded copies may remain.
            </p>
          </section>
        </div>
      </div>
    </main>
  );
}

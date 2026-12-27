import { readFileSync } from "node:fs";
import { setTimeout as pause } from "node:timers/promises";
import { CheckFailed, check, createContext } from "./dev-acceptance-context.mjs";
import { fixedVideo, verifyStream } from "./dev-video.mjs";

const network = () => ({ redirect: "error", signal: AbortSignal.timeout(20000) });
const today = () => new Date().toISOString().slice(0, 10);

async function eventually(read, attempts = 12, delay = 1500) {
  for (let i = 0; i < attempts; i++) {
    const result = await read();
    if (result) return result;
    await pause(delay);
  }
  throw new CheckFailed("Timed out waiting for the dev post or index.");
}

async function uploadFixture({ api, run, stack }, creator, viewer, video) {
  const bytes = video ?? readFileSync(new URL("../../../apps/web/public/editorial/avatar-1.webp", import.meta.url));
  if (!video) check(bytes.length <= 32768 && bytes.toString("ascii", 8, 12) === "WEBP", "Expected a tiny WebP fixture.");
  const contentType = video ? "video/mp4" : "image/webp";
  const extension = video ? ".mp4" : ".webp";
  run.days.add(today());
  const denied = await api(viewer, "/posts/upload", "POST", {
    profileId: viewer.profileId, media: [{ contentType: "image/webp", sizeBytes: 1024 }]
  }, 403);
  check(denied.code === "EMAIL_VERIFICATION_REQUIRED", "Verification gate failed.");
  const { profileId } = creator;
  const media = [{ contentType, sizeBytes: bytes.length }];
  run.video = !!video;
  const reservation = await api(creator, "/posts/upload", "POST", { profileId, media });
  const { postId } = reservation;
  check(/^post_[0-9a-f-]{36}$/.test(postId), "Invalid reservation ID.");
  run.postId = postId;
  run.days.add(today());
  const [{ upload, ...item }] = reservation.media;
  const target = new URL(upload.url);
  const expected = "posts/original-v2/" + profileId + "/" + postId + "/0-" + item.mediaId + extension;
  check(reservation.media.length === 1 && /^m_[0-9a-f-]{36}$/.test(item.mediaId) &&
    item.contentType === contentType && item.type === (video ? "VIDEO" : "IMAGE") &&
    item.originalKey === expected && upload.fields.key === expected && upload.fields.bucket === stack.bucket &&
    target.origin === `https://${stack.bucket}.s3.${stack.region}.amazonaws.com` && target.pathname === "/",
    "Unexpected dev upload target.");
  const form = new FormData();
  for (const [key, value] of Object.entries(upload.fields)) form.append(key, value);
  form.append("file", new Blob([bytes], { type: contentType }), "fixture" + extension);
  check((await fetch(target, { ...network(), method: "POST", body: form })).ok, "Dev S3 upload failed.");
  await api(creator, "/posts", "POST", {
    postId, profileId, media: [item], visibility: "FOLLOWERS", caption: run.title, publicPreview: run.preview
  }, 201);
  await eventually(async () => {
    const { post } = await api(creator, "/posts/" + postId);
    check(post.status !== "FAILED", "Dev media processing failed.");
    return post.status === "READY";
  }, video ? 48 : 40, video ? 4000 : 1500);
  return "/profiles/" + creator.username + "/posts/" + postId;
}

async function privateHelp({ api, run }, creator, viewer) {
  const route = "/me/support";
  await api(null, route, "GET", undefined, 401);
  check(!(await api(viewer, route)).cases.length, "New account had a support history.");
  const submission = {
    category: "ACCOUNT", requestId: run.helpRequestId, message: "Disposable acceptance check " + run.title
  };
  const { case: opened } = await api(viewer, route, "POST", submission);
  check(/^[a-f0-9-]{36}$/.test(opened.id) && opened.status === "OPEN", "Could not open test request.");
  run.helpCaseId = opened.id;
  const { case: retry } = await api(viewer, route, "POST", submission);
  check(retry.id === opened.id && retry.revision === opened.revision &&
    retry.messages.length === 1 && retry.messages[0].body === submission.message &&
    !Object.hasOwn(retry.messages[0], "requestId"), "Support retry failed.");
  check(!(await api(creator, route)).cases.length, "Support messages crossed accounts.");
  const withdraw = route + "/ACCOUNT?revision=" + encodeURIComponent(opened.revision);
  await api(creator, withdraw, "DELETE", undefined, 409);
  await api(viewer, withdraw, "DELETE");
  const { cases } = await api(viewer, route);
  check(cases.length === 1 && cases[0].status === "WITHDRAWN" && !cases[0].messages.length,
    "Withdrawal left a support message.");
  console.log("Passed private support, safe retry, account isolation and withdrawal.");
}

async function exercise(context, video) {
  const { account, api, run, stack } = context;
  const creator = await account(true);
  const viewer = await account(false);
  for (const [path, method] of [
    ["/moderation/reports", "GET"], ["/moderation/decisions", "GET"],
    ["/moderation/review", "POST"], ["/moderation/decisions", "POST"]
  ]) {
    // A disposable verified creator never receives a moderator grant. Even
    // an empty input must be denied before inspection or decision validation.
    const denied = await api(creator, path, method, method === "POST" ? {} : undefined, 403);
    check(denied.code === "MODERATOR_REQUIRED", "Missing moderator gate.");
  }
  console.log("Passed moderator restrictions for verified ordinary accounts.");
  const { profiles } = await api(null, "/creators/search?q=" + creator.username.slice(0, -3));
  check(profiles.some(p => p.profileId === creator.profileId && p.username === creator.username && !p.userId),
    "Creator prefix search failed.");
  console.log("Passed Firebase authentication, onboarding and prefix search.");
  await privateHelp(context, creator, viewer);

  const path = await uploadFixture(context, creator, viewer, video);
  const { postId } = run;
  for (const [person, route] of [[null, "/public" + path], [viewer, path]]) {
    const denied = await api(person, route, "GET", undefined, 403);
    check(denied.code === "POST_LOCKED" && !denied.post && denied.publicPreview === run.preview &&
      !denied.caption && !denied.media, "Locked post did not separate public and private content.");
  }
  await api(viewer, "/posts/" + postId, "GET", undefined, 404);
  const reportPath = "/posts/" + postId + "/reports";
  await api(viewer, reportPath, "POST", { target: "post", reason: "other" }, 404);
  const previewReceipt = await api(viewer, reportPath, "POST", { target: "preview", reason: "other" }, 202);
  check(previewReceipt.received === true, "Preview reporting failed.");
  console.log("Passed verification, media processing, private post gates and preview-only reporting.");

  const orbitPath = "/me/orbits/1";
  const orbitFeed = "/feed?orbitId=1";
  const config = { profileIds: [creator.profileId], theme: "lunar", title: run.title };
  const { orbit } = await api(viewer, orbitPath, "PUT", config);
  check(orbit.revision && (await api(viewer, "/me/orbits")).orbits[0]?.revision === orbit.revision,
    "Custom orbit missing.");
  check(!(await api(creator, "/me/orbits")).orbits.length && !(await api(creator, orbitFeed)).posts.length,
    "A different viewer could read the orbit.");
  const edit = { ...config, revision: orbit.revision, theme: "ember" };
  await api(creator, orbitPath, "PUT", edit, 409);
  const { orbit: changed } = await api(viewer, orbitPath, "PUT", edit);
  check(changed.revision !== orbit.revision && changed.theme === "ember", "Orbit edit failed.");
  await api(viewer, orbitPath, "PUT", edit, 409);
  await api(viewer, orbitPath + "?revision=" + encodeURIComponent(orbit.revision), "DELETE", undefined, 409);
  const onlyPost = async route => (await api(viewer, route)).posts.find(item => item.postId === postId);
  const locked = await eventually(() => onlyPost(orbitFeed));
  check(locked.locked && !locked.media.length && !locked.caption && locked.publicPreview === run.preview,
    "Incorrect locked orbit preview or access.");

  const follow = "/subscriptions/profile/" + creator.profileId;
  await api(viewer, follow, "PUT");
  await api(viewer, follow, "PUT");
  check((await onlyPost(orbitFeed))?.media.length === 1 &&
    (await onlyPost("/feed?following=true"))?.locked === false, "Followed media missing.");
  const { post } = await api(viewer, path);
  const signed = new URL(post.media[0].url);
  const prefix = `/posts/processed/${video ? "" : "images-v2/"}${creator.profileId}/${postId}/`;
  check(signed.origin === stack.media && signed.pathname.startsWith(prefix), "Wrong media origin or key.");
  if (video) {
    await verifyStream(stack.media, prefix, post.media[0]);
    console.log("Passed both signed HLS renditions, private manifests, segment delivery and unsigned denial.");
  }
  const delivered = await fetch(signed, network());
  check(delivered.ok && (await delivered.arrayBuffer()).byteLength > 0, "Signed photo or poster unavailable.");
  signed.search = "";
  const unsigned = await fetch(signed, network());
  await unsigned.body?.cancel();
  check(unsigned.status === 403, "Unsigned media request succeeded.");
  console.log("Passed private orbits, edit conflicts, following and signed CloudFront delivery.");
  await viewer.checkWeb?.(path, signed.pathname, !!video);

  const saved = "/posts/" + postId + "/saved";
  const comments = "/posts/" + postId + "/comments";
  await api(viewer, path + "/like", "POST");
  await api(viewer, path + "/like", "POST");
  await api(viewer, saved, "PUT");
  check((await api(viewer, "/me/saved")).saved[0]?.postId === postId &&
    !(await api(creator, "/me/saved")).saved.length, "Saved posts crossed accounts.");
  const reply = { body: "Temporary reply " + run.title, requestId: run.requestId };
  run.commentId = (await api(viewer, comments, "POST", reply, 201)).commentId;
  const retry = await api(viewer, comments, "POST", reply);
  const discussion = await api(creator, comments);
  check(retry.commentId === run.commentId && discussion.comments.length === 1 &&
    discussion.comments[0].canDelete, "Comment retry created a duplicate.");
  const report = comments + "/" + encodeURIComponent(run.commentId) + "/reports";
  await api(viewer, report, "POST", { reason: "other" }, 404);
  for (let attempt = 0; attempt < 2; attempt++) {
    check((await api(creator, report, "POST", { reason: "other" }, 202)).received === true,
      "Comment report failed.");
  }
  const insights = await api(creator, "/me/insights");
  check(insights.posts.length === 1 && insights.posts[0].postId === postId &&
    insights.posts[0].likeCount === 1 && insights.posts[0].commentCount === 1 &&
    !(await api(viewer, "/me/insights")).posts.length, "Wrong insight counts or scope.");
  const inbox = async user => (await api(user, "/me/activity?notices=1")).events;
  const events = await inbox(creator);
  check(events.map(item => item.kind).sort().join() === "COMMENT,FOLLOW,LIKE" &&
    events.every(item => item.actor.profileId === viewer.profileId && !item.read) &&
    !JSON.stringify(events).includes(run.title) && !(await inbox(viewer)).length, "Activity scope failed.");
  const throughId = events[0].id;
  await api(viewer, "/me/activity/read", "PUT", { throughId }, 404);
  await api(creator, "/me/activity/read", "PUT", { throughId });
  const read = await inbox(creator);
  check(read.length === 3 && read.every(item => item.read), "Activity watermark failed.");
  await api(viewer, path, "PATCH", { caption: "Rejected" }, 403);
  await api(creator, path, "PATCH", { caption: "Updated test photo" });
  const updated = (await api(viewer, path)).post;
  check(updated.caption === "Updated test photo" && updated.publicPreview === run.preview, "Owner edit failed.");
  await api(creator, path, "PATCH", { publicPreview: "" });
  console.log("Passed likes, comment and report retries, private saves, insights, activity and creator permissions.");

  await api(creator, comments + "/" + encodeURIComponent(run.commentId), "DELETE");
  await api(viewer, path + "/like", "DELETE");
  await api(viewer, saved, "DELETE");
  await api(viewer, follow, "DELETE");
  check(!(await inbox(creator)).length && (await onlyPost(orbitFeed))?.locked,
    "Withdrawn activity or access persisted.");
  const revoked = await api(viewer, path, "GET", undefined, 403);
  check(!revoked.publicPreview && !revoked.post && !revoked.caption, "Revocation kept the removed preview.");
  await api(viewer, orbitPath + "?revision=" + encodeURIComponent(changed.revision), "DELETE");
  check(!(await api(viewer, "/me/orbits")).orbits.length && !(await api(viewer, orbitFeed)).posts.length,
    "Deleted orbit persisted.");
  console.log("Passed activity withdrawal, access revocation and orbit deletion.");
  await viewer.disableViewer();
  await api(viewer, "/me/support", "GET", undefined, 403);
  console.log("Passed disabled Firebase user rejection on an uncached token.");
}

async function main() {
  const withWeb = process.argv.length === 4 && process.argv[3] === "--check-web";
  const oneVideo = process.argv[2] === "--run-one-dev-video";
  check((process.argv.length === 3 || withWeb) && (process.argv[2] === "--run-dev" || oneVideo),
    "No action taken. Pass --run-dev to explicitly test the configured dev stack.");
  check(!withWeb || (!process.env.PWDEBUG && !process.env.DEBUG), "Turn off debugging for private browser checks.");
  const video = oneVideo ? fixedVideo() : undefined;
  const context = createContext(withWeb);
  try {
    await exercise(context, video);
  } finally {
    await context.cleanup();
  }
}

main().catch(error => {
  console.error(error instanceof CheckFailed ? error.message : "Dev acceptance failed. Check configuration and AWS access.");
  process.exitCode = 1;
});

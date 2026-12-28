// Local-only Mobile Safari fixtures. Only the temporary export uses Firebase's
// emulator transport. No .env files, backend code or credentials are copied.
import { execFileSync } from "node:child_process";
import { appendFileSync, cpSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { json as readJson } from "node:stream/consumers";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import sirv from "sirv";

const work = process.argv[2];
if (!work) throw new Error("Supply the runner's temporary directory.");
const moderator = process.argv[3] === "--moderation";
const project = fileURLToPath(new URL("../../", import.meta.url));
// Use the same exported profile and post shells as the deployed site.
const rewrite = runInNewContext(readFileSync(join(project, "infra/lib/web-router.js"), "utf8") + "\nhandler");
const app = join(work, "web");
const account = {
  userId: "fixture-user", profileId: "fixture-profile", username: "reviewer",
  displayName: "Orbit Reviewer", email: "reviewer@example.test",
};
const identity = {
  localId: account.userId, email: account.email, displayName: account.displayName, emailVerified: true,
  providerUserInfo: [{ providerId: "password", email: account.email, rawId: account.email }],
};
const profile = {
  ...account, bio: "A local creator", counts: { posts: 1, likes: "12" },
  image: { imageId: "fixture", url: "/editorial/avatar-1.webp", width: 172, height: 172 },
};
const now = Date.now();
const post = {
  postId: "post_fixture", profileId: account.profileId, caption: "After sunset", status: "READY",
  visibility: "FOLLOWERS", likeCount: 12, commentCount: 2, createdAt: new Date(now - 86_400_000).toISOString(),
  thumbnail: { type: "IMAGE", url: "/editorial/08.webp" }, mediaCount: 1,
};

// Safari can pan the *page* beneath the keyboard. A second, distinct post
// makes that visible to the test, including after rotating the phone.
const visitor = {
  profileId: "fixture-visitor", username: "sunset", displayName: "Orbit Visitor",
  bio: "Landscapes", counts: { posts: 2, likes: "24" },
};
const landscapes = [
  {
    postId: "post_saved", image: "05",
    caption: "Saved landscape. After a long climb we stopped to watch the light change. The clouds lifted slowly and for a moment the whole valley was quiet. The last frame was my favorite.",
  },
  { postId: "post_next", image: "08", caption: "The next landscape" },
].map(({ postId, image, caption }, index) => ({
  ...post, postId, caption, profileId: visitor.profileId, visibility: "PUBLIC", commentCount: index ? 0 : 1,
  createdAt: new Date(now - (index + 1) * 86_400_000).toISOString(),
  thumbnail: { mediaId: "image_" + image, position: 0, type: "IMAGE", url: "/editorial/" + image + ".webp" },
}));

const subject = {
  target: "comment", reason: "spam", reportedAt: new Date(now - 3_600_000).toISOString(),
  postId: "post_other", commentId: "comment_other",
};
const reportToken = "fixture-report";
const hiddenPostNotice = {
  id: "0193ee1b-036f-7f97-895f-6d1279c1753a",
  caseId: "0193eeda-036f-7048-82ab-4f927c129aba",
  postId: "0193eb78-1175-7953-859c-57312804213a",
  kind: "MODERATION", action: "hide-post", rationale: "rights",
  read: false, createdAt: new Date(now - 60_000).toISOString(),
};

function moderation(request, path, json) {
  if (!moderator || request.headers.authorization !== "Bearer fixture-id") {
    return json({ message: "Moderator required" }, 403);
  }
  if (request.method === "POST" && request.headers.origin !== origin) {
    return json({ message: "Local requests only" }, 403);
  }
  if (request.method === "POST" && path === "/api/moderation/decisions") {
    // Fail even if a client bug silently ignores the rejection after Cancel.
    writeFileSync(join(work, "decision-attempted"), "");
  }
  if (request.method === "GET" && path === "/api/moderation/reports") {
    const { searchParams } = new URL(request.url, origin);
    const matches = ["target", "reason"].every(key => !searchParams.get(key) || searchParams.get(key) === subject[key]);
    return json({ reports: matches ? [{ ...subject, reportToken }] : [] });
  }
  if (request.method === "GET" && path === "/api/moderation/decisions") {
    return json({ decisions: [] });
  }
  if (request.method === "POST" && path === "/api/moderation/review") {
    return readJson(request).then(input => {
      if (input?.reportToken !== reportToken) return json({ message: "Unknown report" }, 400);
      return json({
        ...subject, reviewToken: "fixture-review", status: "READY",
        author: "visitor", comment: "Private fixture comment", canShowMedia: false,
        actions: ["resolve", "remove-comment"],
      });
    }, () => json({ message: "Invalid review request" }, 400));
  }
  return json({ message: "Fixture is read-only" }, 405);
}

function handle(request, response) {
  response.setHeader("cache-control", "no-store");
  response.setHeader("referrer-policy", "strict-origin-when-cross-origin");
  response.setHeader("content-security-policy",
    "default-src 'self'; connect-src 'self'; img-src 'self' blob: data:; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; form-action 'self'; frame-src 'none'");
  const path = request.url.split("?")[0];
  const json = (data, status = 200) => response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(data));
  if (path.startsWith("/api/moderation/")) return moderation(request, path, json);
  if (request.method === "POST") {
    request.resume();
    if (/^\/api\/posts\/[^/]+\/comments$/.test(path) || path.startsWith("/api/me/support")) {
      writeFileSync(join(work, "message-attempted"), "");
    }
    if (path === "/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword") {
      return json({ ...identity, idToken: "fixture-id", refreshToken: "fixture-refresh", expiresIn: "3600" });
    }
    if (path === "/identitytoolkit.googleapis.com/v1/accounts:lookup") return json({ users: [identity] });
  }
  if (request.method !== "GET" && request.method !== "HEAD") return json({ message: "Fixture is read-only" }, 405);
  if (path === "/fixture") {
    response.writeHead(200, { "content-type": "text/html" });
    const role = moderator ? "moderator" : "Orbit";
    return response.end(`<meta name="viewport" content="width=device-width"><a href="/auth/?next=%2Fme%2F">Sign in to local ${role} fixture</a>`);
  }
  if ((path.startsWith("/api/me") || path.startsWith("/api/profiles/") || path.startsWith("/api/posts/")) &&
      request.headers.authorization !== "Bearer fixture-id") {
    return json({ message: "Sign in to the fixture" }, 401);
  }
  for (const item of landscapes) {
    if (path === "/api/profiles/sunset/posts/" + item.postId) {
      return json({ post: { ...item, media: [item.thumbnail], liked: false } });
    }
    if (path === "/api/posts/" + item.postId + "/saved") return json({ saved: item === landscapes[0] });
    if (path === "/api/posts/" + item.postId + "/comments") {
      const comments = item.commentCount ? [{
        commentId: "comment_saved", body: "An early start!", username: visitor.username,
        displayName: visitor.displayName, createdAt: item.createdAt, canDelete: false,
      }] : [];
      return json({ comments, commentCount: comments.length });
    }
  }
  switch (path) {
    case "/api/discover": return json({ posts: [] });
    case "/api/creators/search": return json({ profiles: [] });
    case "/api/me": return json({ status: "ready", user: moderator ? { ...account, canModerate: true } : account });
    case "/api/me/memberships": return json({ enabled: false, creatorStatus: "disabled", memberships: [] });
    case "/api/me/support": return json({ cases: [{
      id: "fixture-request", category: "SAFETY", status: "REPLIED", revision: "fixture-revision",
      createdAt: post.createdAt, updatedAt: new Date(now).toISOString(), expiresAt: Math.floor(now / 1000) + 86400,
      messages: [
        { author: "YOU", body: "How do I mute someone?", createdAt: post.createdAt },
        { author: "SUPPORT", body: "Private fixture reply", createdAt: new Date(now).toISOString() },
      ],
    }] });
    case "/api/me/insights": return json({
      asOf: new Date(now).toISOString(), partial: false,
      posts: [{ ...post, mediaType: "IMAGE", thumbnailUrl: post.thumbnail.url }],
    });
    case "/api/me/activity": {
      const notices = new URL(request.url, origin).searchParams.get("notices");
      if (notices === "only") return json({ events: moderator ? [] : [hiddenPostNotice] });
      return json({ events: [
        ...(!moderator && notices === "1" ? [hiddenPostNotice] : []),
        {
          id: "event", kind: "LIKE", postId: post.postId, read: false, createdAt: post.createdAt,
          actor: { username: "sunset", profileId: "fixture-visitor", displayName: "Orbit Visitor" },
        },
      ] });
    }
    case "/api/me/saved": return json({ saved: [{
      postId: "post_saved", username: "sunset", caption: "Saved landscape", thumbnail: "/editorial/05.webp",
    }] });
    case "/api/profiles/reviewer": return json({ profile });
    case "/api/profiles/reviewer/posts": return json({ posts: [post] });
    case "/api/profiles/sunset": return json({ profile: visitor });
    case "/api/profiles/sunset/posts": return json({ posts: landscapes });
    default:
      request.url = rewrite({ request: { uri: path } }).uri;
      return serve(request, response, () => json({ message: "No fixture" }, 404));
  }
}

const server = createServer(handle);
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const origin = "http://127.0.0.1:" + server.address().port;
mkdirSync(app);
for (const file of ["src", "public", "package.json", "tsconfig.json", "next.config.ts"]) {
  cpSync(join(project, "apps/web", file), join(app, file), { recursive: true });
}
symlinkSync(join(project, "node_modules"), join(app, "node_modules"), "dir");
appendFileSync(join(app, "src/lib/firebase.ts"), `
import { connectAuthEmulator } from "firebase/auth";
if (typeof window !== "undefined") connectAuthEmulator(firebaseAuth, "${origin}", { disableWarnings: true });
`);
execFileSync(process.execPath, [join(app, "node_modules/next/dist/bin/next"), "build", "--webpack"], {
  cwd: app, stdio: "inherit",
  env: {
    PATH: process.env.PATH, NEXT_TELEMETRY_DISABLED: "1", NEXT_PUBLIC_API_URL: origin + "/api",
    NEXT_PUBLIC_FIREBASE_API_KEY: "orbit-fixture", NEXT_PUBLIC_FIREBASE_PROJECT_ID: "demo-orbit-fixture",
    NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN: "localhost", NEXT_PUBLIC_FIREBASE_APP_ID: "orbit-fixture",
  },
});
const serve = sirv(join(app, "out"), { maxAge: 0 });
writeFileSync(join(work, "origin"), origin);
console.log("Local Orbit fixture", origin);

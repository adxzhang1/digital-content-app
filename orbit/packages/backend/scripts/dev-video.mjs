import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { check } from "./dev-acceptance-context.mjs";

// Explicit opt-in only. A changed or replaced clip must be reviewed before
// running another metered job. No paths, URLs or durations come from the CLI.
export function fixedVideo() {
  const bytes = readFileSync(new URL("../../../apps/web/public/editorial/motion.mp4", import.meta.url));
  check(bytes.length === 1921780 && createHash("sha256").update(bytes).digest("hex") ===
    "9faa1c91637faf648b63082958345804087e5845a562c87cebfc823d16836967",
    "Expected the approved seven-second silent MP4.");
  check(process.env.AWS_REGION === "us-west-2", "Video check is limited to the existing dev region.");
  return bytes;
}

async function get(url, headers) {
  return fetch(url, { headers, redirect: "error", signal: AbortSignal.timeout(15000) });
}

async function playlist(url) {
  const response = await get(url);
  check(response.ok && response.headers.get("cache-control")?.includes("no-store"), "Missing or cacheable playlist.");
  const text = await response.text();
  check(text.startsWith("#EXTM3U") && text.length < 65536, "Invalid HLS manifest.");
  return text.split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith("#"));
}

async function requireSigned(url) {
  const unsigned = new URL(url);
  unsigned.search = "";
  const denied = await get(unsigned);
  await denied.body?.cancel();
  check(denied.status === 403, "Unsigned video URL was not denied.");
}

// An authorized viewer must be able to start either rendition. Validate
// every origin and path before making requests, including nested references.
export async function verifyStream(origin, root, video) {
  check(video.type === "VIDEO" && /^m_[0-9a-f-]{36}$/.test(video.mediaId), "Expected a video.");
  const folder = root + "0-" + video.mediaId + "/hls/";
  function resolve(value, parent, leaf) {
    const url = new URL(value, parent);
    check(url.origin === origin && !url.username && !url.password && !url.hash &&
      url.pathname.startsWith(folder) && leaf.test(url.pathname.slice(folder.length)) &&
      ["Policy", "Signature", "Key-Pair-Id"].every(name => url.searchParams.get(name)),
      "Unexpected HLS target.");
    return url;
  }
  const master = resolve(video.sources?.hls?.url, origin, /^master\.m3u8$/);
  const variants = await playlist(master);
  check(variants.length === 2, "Expected two video renditions.");
  await requireSigned(master);
  const seen = new Set();
  for (const path of variants) {
    const variant = resolve(path, master, /^master-(480|720)\.m3u8$/);
    seen.add(variant.pathname);
    const chunks = await playlist(variant);
    check(chunks.length > 0, "Missing HLS media.");
    const segment = resolve(chunks[0], variant, /^master-(480|720)[0-9_-]+\.ts$/);
    const response = await get(segment, { range: "bytes=0-375" });
    const bytes = new Uint8Array(await response.arrayBuffer());
    check(response.ok && bytes.length >= 376 && bytes[0] === 0x47 && bytes[188] === 0x47,
      "Signed video segment did not contain MPEG-TS packets.");
    await requireSigned(segment);
  }
  check(seen.size === 2, "Duplicate HLS variant.");
}

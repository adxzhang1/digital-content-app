import { chromium } from "@playwright/test";
import { CheckFailed, check } from "./dev-acceptance-context.mjs";

// A disposable browser signs in to the deployed site. The browser can read
// test content, but cannot send mail, submit a form to Stripe or mutate AWS.
function permitted(request, stack) {
  const { origin, pathname } = new URL(request.url());
  const method = request.method();
  if ([stack.web, stack.api, stack.media].includes(origin)) {
    return ["GET", "HEAD", "OPTIONS"].includes(method);
  }
  if (origin === "https://identitytoolkit.googleapis.com") {
    return ["OPTIONS", "POST"].includes(method) &&
      ["/v1/accounts:signInWithPassword", "/v1/accounts:lookup"].includes(pathname);
  }
  return origin === "https://securetoken.googleapis.com" &&
    pathname === "/v1/token" && ["OPTIONS", "POST"].includes(method);
}

export async function checkHostedViewer(stack, credentials, path, caption, preview, photoKey, video = false) {
  check(/^\/profiles\/orbit-qa-[0-9a-f]{18}\/posts\/post_[0-9a-f-]{36}$/.test(path) &&
    /^orbit-qa-[0-9a-f]{18}@example\.invalid$/.test(credentials.email), "Expected only disposable web fixtures.");
  const postUrl = stack.web + path + "/";
  const browser = await chromium.launch({ channel: "chrome" });
  let step = "opening the guest permalink";
  try {
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: "block"
    });
    page.setDefaultTimeout(18000);
    let requestedReviews = false;
    let checkingGuest = true;
    let guestRequestedMedia = false;
    let servedPlaylist = false;
    const stream = photoKey.replace(/\/thumbnail\.0000000\.jpg$/, "/hls/master.m3u8");
    const postFolder = photoKey.slice(0, photoKey.lastIndexOf("/") + 1);
    page.on("response", response => {
      if (!video || !response.ok()) return;
      const url = new URL(response.url());
      if (url.origin === stack.media && url.pathname === stream) servedPlaylist = true;
    });
    await page.context().route("**/*", route => {
      const request = route.request();
      const url = new URL(request.url());
      if (checkingGuest && url.origin === stack.media && url.pathname.startsWith(postFolder)) {
        guestRequestedMedia = true;
        return route.abort();
      }
      if (url.origin === stack.api && url.pathname.startsWith("/moderation/")) {
        requestedReviews = true;
        return route.abort();
      }
      return permitted(request, stack) ? route.continue() : route.abort();
    });

    async function locked() {
      checkingGuest = true;
      await page.goto(postUrl);
      await page.getByText(preview, { exact: true }).waitFor();
      await page.getByRole("link", { name: "Sign in to follow" }).waitFor();
      // The feed mounts one empty player before choosing any media. Only
      // an assigned source, decoded frame or network request signals access.
      const emptyPlayer = await page.locator("video").evaluateAll(players => players.every(player =>
        !player.currentSrc && !player.src && !player.srcObject && player.readyState < 2 && !player.videoWidth));
      check(emptyPlayer && !guestRequestedMedia && !(await page.getByText(caption, { exact: true }).count()) &&
        !(await page.locator(`img[src^="${stack.media}${postFolder}"]`).count()), "Guest saw private content.");
    }
    await locked();
    step = "signing in to the verified web origin";
    await page.getByRole("link", { name: "Sign in to follow" }).click();
    await page.waitForURL(url => url.origin === stack.web && url.pathname === "/auth/" &&
      url.searchParams.get("next") === path + "/");
    await page.getByLabel("Email address").fill(credentials.email);
    await page.getByLabel("Password", { exact: true }).fill(credentials.password);
    checkingGuest = false;
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.waitForURL(postUrl);
    step = "loading the authorized caption";
    await page.getByText(caption, { exact: true }).waitFor();
    if (video) {
      step = "decoding the signed video";
      await page.waitForFunction(() => Array.from(document.querySelectorAll("video")).some(player =>
        player.videoWidth > 0 && player.readyState >= 2 && player.currentTime > 0.1));
      check(servedPlaylist && stream !== photoKey, "Missing authorized HLS master playlist.");
    } else {
      step = "loading the authorized photo";
      await page.waitForFunction(({ media, photoKey }) =>
        Array.from(document.images).some(img => img.currentSrc.startsWith(media + "/posts/") &&
          new URL(img.currentSrc).pathname === photoKey && img.complete && img.naturalWidth > 0),
        { media: stack.media, photoKey }
      );
    }
    step = "opening the viewer's withdrawn support thread";
    await page.goto(stack.web + "/help/?category=ACCOUNT");
    await page.getByText("Withdrawn", { exact: true }).waitFor();
    step = "checking the restricted review page as an ordinary account";
    await page.goto(stack.web + "/moderation/");
    await page.getByRole("heading", { name: "Restricted access" }).waitFor();
    await page.getByRole("button", { name: "More", exact: true }).click();
    await page.getByRole("button", { name: "Sign out", exact: true }).waitFor();
    check(!(await page.getByRole("link", { name: "Moderation", exact: true }).count()),
      "Review link appeared for an ordinary account.");
    step = "signing out and rechecking the locked post";
    await page.getByRole("button", { name: "Sign out", exact: true }).click();
    await page.waitForURL(stack.web + "/");
    step = "checking the guest lock after sign-out";
    await locked();
    step = "checking the restricted review page as a guest";
    await page.goto(stack.web + "/moderation/");
    await page.getByRole("main").getByRole("link", { name: "Sign in", exact: true }).waitFor();
    check(!requestedReviews && !guestRequestedMedia, "Unexpected request for private data.");
    console.log("Passed hosted Chrome sign-in, exact return, private " + (video ? "video playback" : "image load") +
      ", Help, sign-out and reviewer gates.");
  } catch {
    // Playwright errors can contain passwords, DOM text or signed URLs.
    throw new CheckFailed("Hosted Chrome check failed while " + step + ".");
  } finally {
    await browser.close();
  }
}

import { expect, test, type Page } from "./local-test";

test.use({ viewport: { width: 402, height: 652 }, isMobile: true, hasTouch: true });

async function openMore(page: Page) {
  await page.getByRole("button", { name: "More", exact: true }).tap();
  const menu = page.getByRole("dialog", { name: "More on Orbit" });
  await expect(menu).toBeVisible();
  return menu;
}

for (const from of ["/about/", "/help/"]) {
  test(`More opens Memberships at the top from a scrolled ${from} and preserves Back`, async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem("orbit:editorial:v1:guest", JSON.stringify({ "orbit-miareyes": { saved: true } }));
    });
    await page.goto(from);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    if (from === "/help/") await expect(page.getByRole("link", { name: "Sign in for support" })).toBeVisible();
    // A small carry-over is still inside the viewport but under the masthead.
    await page.evaluate(offset => window.scrollTo(0, offset), from === "/about/" ? 32 : 180);
    const before = await page.evaluate(() => window.scrollY);
    expect(before).toBeGreaterThan(30);
    const menu = await openMore(page);
    await menu.getByRole("link", { name: "Following & memberships" }).tap();
    await expect(page).toHaveURL("/me/subscriptions/");
    await expect(page.getByRole("button", { name: "Unfollow @miareyes" })).toBeVisible();
    const heading = page.getByRole("heading", { name: "Memberships", exact: true });
    await expect(heading).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
    const header = await page.getByRole("banner").boundingBox();
    expect((await heading.boundingBox())!.y).toBeGreaterThan(header!.y + header!.height);
    await page.evaluate(() => window.scrollTo(0, 16));
    await page.goBack();
    await expect(page).toHaveURL(from);
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(before);
    await page.goForward();
    await expect(page).toHaveURL("/me/subscriptions/");
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(16);
  });
}

test("About anchors work after using the menu and a modified click leaves the menu intact", async ({ page }) => {
  await page.goto("/help/");
  const menu = await openMore(page);
  const about = menu.getByRole("link", { name: /About Orbit/ });
  const tab = page.context().waitForEvent("page");
  await about.click({ modifiers: ["ControlOrMeta"] });
  const other = await tab;
  await expect(other).toHaveURL("/about/");
  await other.close();
  await expect(menu).toBeVisible();
  await about.tap();
  await page.getByRole("link", { name: "Community guidelines" }).tap();
  await expect(page).toHaveURL("/about/#community");
  await expect(page.locator("#community")).toBeInViewport();
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(100);
});

test("only backdrop taps dismiss More, Muted creators and Contents", async ({ page }) => {
  await page.route("**/discover*", route => route.fulfill({
    headers: { "access-control-allow-origin": "*" }, json: { posts: [] },
  }));
  await page.goto("/?post=orbit-1");
  const menu = await openMore(page);
  await menu.tap({ position: { x: 10, y: 36 } });
  const box = await menu.boundingBox();
  await page.mouse.move(box!.x + 10, box!.y + 36);
  await page.mouse.down();
  await page.mouse.move(4, 12);
  await page.mouse.up();
  await expect(menu).toBeVisible();
  await page.touchscreen.tap(4, 12);
  await expect(menu).toBeHidden();
  await openMore(page);
  await menu.getByRole("button", { name: "Muted creators" }).tap();
  const muted = page.getByRole("dialog", { name: "Muted creators" });
  await expect(muted).toBeVisible();
  await page.touchscreen.tap(4, 12);
  await expect(muted).toBeHidden();
  await page.getByRole("button", { name: "Open contents" }).tap();
  const contents = page.getByRole("dialog", { name: "Contents" });
  await expect(contents).toBeVisible();
  await contents.tap({ position: { x: 10, y: 36 } });
  await expect(contents).toBeVisible();
  await page.touchscreen.tap(4, 12);
  await expect(contents).toBeHidden();
});

test("a backdrop tap keeps an unsaved form open", async ({ page }) => {
  await page.goto("/orbits/");
  await page.getByRole("button", { name: "New orbit" }).tap();
  const name = page.getByRole("textbox", { name: "Orbit name" });
  await name.fill("A new collection");
  await page.touchscreen.tap(4, 12);
  await expect(name).toHaveValue("A new collection");
});

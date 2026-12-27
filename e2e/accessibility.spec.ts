import { expect, test, type Page } from "@playwright/test";
import axe from "axe-core";

const guestPages = [
  "/", "/explore/", "/orbits/", "/saved/", "/about/", "/help/?category=CLOSURE",
  "/auth/", "/activity/", "/me/", "/me/subscriptions/",
];

async function checkScreen(page: Page, label: string) {
  const results = await page.evaluate(async () => {
    await document.fonts.ready;
    const engine = (window as Window & { axe?: typeof axe }).axe;
    if (!engine) throw new Error("Accessibility checker unavailable.");
    const { violations } = await engine.run({
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
      resultTypes: ["violations"],
    });
    return {
      overflow: document.documentElement.scrollWidth - window.innerWidth,
      issues: violations.flatMap(rule => rule.nodes.map(node => ({
        id: rule.id, target: node.target, problem: node.failureSummary,
      }))),
    };
  });
  expect.soft(results.issues, label).toEqual([]);
  expect.soft(results.overflow, label + " fits the viewport").toBeLessThanOrEqual(1);
}

for (const [width, height] of [[390, 844], [568, 320], [1440, 900]]) {
  test(`guest accessibility and page width at ${width} × ${height}`, async ({ page, baseURL }) => {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ reducedMotion: "reduce" });
    const origin = new URL(baseURL!).origin;
    await page.route("**/*", route => {
      const url = new URL(route.request().url());
      if (url.origin === origin) return route.continue();
      if (url.pathname === "/discover") return route.fulfill({
        headers: { "access-control-allow-origin": "*" }, json: { posts: [] },
      });
      return route.abort();
    });
    for (const path of guestPages) {
      await page.goto(path);
      await page.locator(path === "/" ? "article" : "main h1").first().waitFor();
      await page.addScriptTag({ content: axe.source });
      await checkScreen(page, path);
      const dialogs = path === "/" ? ["Open contents", "More"] : path === "/orbits/" ? ["New orbit"] : [];
      for (const name of dialogs) {
        await page.getByRole("button", { name, exact: true }).click();
        await expect(page.getByRole("dialog")).toBeVisible();
        await checkScreen(page, name);
        await page.keyboard.press("Escape");
        await expect(page.getByRole("dialog")).toHaveCount(0);
      }
    }
  });
}

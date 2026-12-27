import { expect, test as base } from "@playwright/test";

export { expect };
export type { BrowserContext, Locator, Page } from "@playwright/test";

// Test-specific mocks run before this context handler. An omitted mock
// must never turn an ordinary browser suite into a live AWS/Firebase check.
export const test = base.extend<{ localNetwork: void }>({
  localNetwork: [async ({ context, baseURL }, use) => {
    const origin = new URL(baseURL!).origin;
    const unexpected = new Set<string>();
    await context.route("**/*", route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin === origin) return route.continue();
      unexpected.add(request.method() + " " + url.hostname + url.pathname);
      return route.abort("blockedbyclient");
    });
    await use();
    expect([...unexpected], "Unmocked remote requests were blocked").toEqual([]);
  }, { auto: true }],
});

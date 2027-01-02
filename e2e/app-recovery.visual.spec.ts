import assert from "node:assert/strict";
import { savingReviewImages } from "./stable-capture";
import { prove } from "../scripts/test-support/prove";
import { expect, test, type Page, type Response } from "@playwright/test";

async function waitForCompletedRead(page: Page, pathname: string) {
  const request = await page.waitForRequest(
    (candidate) =>
      candidate.method() === "GET" &&
      new URL(candidate.url()).pathname === pathname,
  );
  const response = await request.response();
  if (response === null) throw new Error(`No response for ${pathname}.`);
  expect(response.status()).toBe(200);
  expect(await response.finished()).toBeNull();
}

async function expectNoHorizontalOverflow(page: Page) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
}

test(
  "offers recovery even when the entry script never starts",
  { tag: "@mobile-only" },
  async ({ page }) => {
    await page.route("**/src/main.tsx*", (route) => route.abort("failed"));
    const path = "/holdings?access=cash";
    await page.goto(path);

    await expect(
      page.getByRole("heading", { name: "Opening Keel" }),
    ).toBeVisible();
    const reload = page.getByRole("link", { name: "Reload Keel" });
    await expect(reload).toBeVisible();
    expect((await reload.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    await reload.focus();
    await expect(reload).toBeFocused();
    prove(
      test.info(),
      "Entry recovery reload loses the current Holdings query",
      "The fallback link must preserve the route even without JavaScript",
      await reload.evaluate((link) => (link as HTMLAnchorElement).href),
      new URL("/holdings", page.url()).href,
      (url) => assert.equal(url, new URL(path, page.url()).href),
    );
    await expectNoHorizontalOverflow(page);
    await expect(page).toHaveScreenshot("entry-recovery.png", {
      animations: "disabled",
    });

    await page.unroute("**/src/main.tsx*");
    const recoveredData = waitForCompletedRead(page, "/api/holdings-page");
    await reload.click();
    await recoveredData;
    await expect(page).toHaveURL(
      new RegExp(`${path.replace("?", "\\?")}$`, "u"),
    );
    await expect(
      page.getByRole("heading", { level: 1, name: "Holdings" }),
    ).toBeVisible();
    await expect(
      page.getByText("Loading reviewed exposures…", { exact: true }),
    ).toBeHidden();
  },
);

test("opens preloaded holdings as soon as the delayed app is available", async ({
  page,
}) => {
  const path = "/holdings?access=cash";
  const reads: string[] = [];
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith("/api/") && request.method() === "GET")
      reads.push(url.pathname);
  });

  // Hold the module until the shell is visible. Freeze timers so a deferred
  // transition cannot pass just because the browser or network was slow.
  await page.clock.install({ time: new Date("2026-11-01T18:44:00Z") });
  await page.clock.pauseAt(new Date("2026-11-01T18:45:00Z"));
  let release!: () => void;
  const loading = new Promise<void>((resolve) => {
    release = resolve;
  });
  let moduleRequests = 0;
  await page.route("**/src/App.tsx*", async (route) => {
    moduleRequests += 1;
    await loading;
    await route.continue();
  });
  const data = page.waitForResponse(
    (response) => new URL(response.url()).pathname === "/api/holdings-page",
  );
  const message = page.getByText("Loading reviewed exposures…", {
    exact: true,
  });
  let response: Response;
  try {
    await page.goto(path, { waitUntil: "commit" });
    response = await data;
    expect(response.status()).toBe(200);
    await expect(message).toBeVisible();
    await expectNoHorizontalOverflow(page);
  } finally {
    release();
  }
  // No clock advance or extra request is needed to replace the shell.
  await expect(
    page.getByRole("searchbox", { name: "Search holdings", exact: true }),
  ).toBeVisible();
  await expect(message).toBeHidden();
  expect(await response.finished()).toBeNull();
  expect(new URL(page.url()).pathname + new URL(page.url()).search).toBe(path);
  expect(moduleRequests).toBe(1);
  const resume = () =>
    page.evaluate(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
  await page.clock.runFor(1_200);
  await resume();
  await page.clock.runFor(1_000);
  prove(
    test.info(),
    "Opening or briefly refocusing Holdings repeats a collection or auxiliary read",
    "Count every API read spanning the blocked module, its release and a fresh tab return",
    reads,
    ["/api/holdings-page", "/api/portfolio-baseline"],
    (paths) => assert.deepEqual(paths, ["/api/holdings-page"]),
  );
  await page.clock.runFor(60_000);
  const refreshed = waitForCompletedRead(page, "/api/holdings-page");
  await resume();
  await refreshed;
  await page.clock.runFor(1_000);
  expect(reads).toEqual(["/api/holdings-page", "/api/holdings-page"]);
  expect(errors).toEqual([]);
});

test(
  "recovers from a failed main application without retrying on tab resume",
  { tag: "@desktop-only" },
  async ({ page }) => {
    const failures: string[] = [];
    page.on("pageerror", (error) => failures.push(error.message));
    let moduleRequests = 0;
    const apiRequests: string[] = [];
    page.on("request", (request) => {
      if (new URL(request.url()).pathname.startsWith("/api/")) {
        apiRequests.push(request.url());
      }
    });
    await page.route("**/src/App.tsx*", (route) => {
      moduleRequests += 1;
      return route.abort("failed");
    });
    await page.clock.install();
    const path = "/holdings?access=cash";
    await page.goto(path);

    await expect(
      page.getByRole("heading", { name: "Keel couldn’t open" }),
    ).toBeVisible();
    const reload = page.getByRole("button", { name: "Reload Keel" });
    await expect(reload).toBeVisible();
    await expectNoHorizontalOverflow(page);
    await expect(page).toHaveScreenshot("app-recovery.png", {
      animations: "disabled",
    });

    // Admission takes the cross-tab lock asynchronously. The recovery
    // screen can render before the single initial request is dispatched.
    await expect
      .poll(() => [...apiRequests])
      .toEqual([new URL("/api/holdings-page", page.url()).href]);
    for (let hour = 0; hour < 24; hour += 1) {
      await page.evaluate(() => {
        document.dispatchEvent(new Event("visibilitychange"));
        window.dispatchEvent(new Event("pageshow"));
        window.dispatchEvent(new Event("focus"));
      });
      await page.clock.runFor(60 * 60_000);
    }
    expect(moduleRequests).toBe(1);
    prove(
      test.info(),
      "A failed application retries Holdings on tab resume",
      "The browser counts network attempts through a full day of focus and visibility changes",
      apiRequests.length,
      2,
      (requests) => assert.equal(requests, 1),
    );
    expect(failures).toEqual([]);
    await expect(reload).toBeVisible();

    // Wait for this navigation's own admitted request. The failed module
    // cannot consume its response body. Only the recovered app can do so.
    const [preload] = await Promise.all([
      page.waitForRequest(
        (request) =>
          new URL(request.url()).pathname === "/api/holdings-page" &&
          request.method() === "GET",
      ),
      reload.click(),
    ]);
    expect((await preload.response())?.status()).toBe(200);
    await expect.poll(() => moduleRequests).toBe(2);
    await expect(
      page.getByRole("heading", { name: "Keel couldn’t open" }),
    ).toBeVisible();

    // A manual navigation reloads the module graph and retains the current route.
    await page.unroute("**/src/App.tsx*");
    const recoveredData = waitForCompletedRead(page, "/api/holdings-page");
    await reload.click();
    await recoveredData;
    await expect(page).toHaveURL(
      new RegExp(`${path.replace("?", "\\?")}$`, "u"),
    );
    await expect(
      page.getByRole("heading", { level: 1, name: "Holdings" }),
    ).toBeVisible();
    await expect(
      page.getByText("Loading reviewed exposures…", { exact: true }),
    ).toBeHidden();
  },
);

test(
  "recovers from render exception without displaying internal errors",
  { tag: "@mobile-only" },
  async ({ page }) => {
    const uncaught: string[] = [];
    page.on("pageerror", (error) => uncaught.push(error.message));
    await page.route("**/src/App.tsx*", (route) =>
      route.fulfill({
        contentType: "text/javascript",
        body: 'export function App() { window.__keelRenderFaultReached = true; throw new Error("Synthetic private error detail"); }',
      }),
    );
    await page.goto("/");
    await expect(
      page.getByRole("heading", { name: "Keel couldn’t open" }),
    ).toBeVisible();
    await expect(page.getByText("Synthetic private error detail")).toHaveCount(
      0,
    );
    expect(
      await page.evaluate(
        () => Reflect.get(window, "__keelRenderFaultReached") === true,
      ),
    ).toBe(true);
    prove(
      test.info(),
      "A render exception escapes the recovery boundary",
      "Capture errors that reach the browser even when the recovery heading appears",
      uncaught,
      ["Synthetic private error detail"],
      (errors) => assert.deepEqual(errors, []),
    );
    await page.unroute("**/src/App.tsx*");
    const recoveredData = waitForCompletedRead(page, "/api/alpha");
    await page.getByRole("button", { name: "Reload Keel" }).click();
    await recoveredData;
    await expect(
      page.getByRole("region", { name: "Goal overview" }),
    ).toBeVisible();
  },
);

test("shares the last daily Holdings read across tabs and resumes at UTC midnight", async ({
  page,
  context,
}) => {
  const second = await context.newPage();
  const today = new Date("2026-11-01T23:59:00Z");
  await page.clock.setFixedTime(today);
  await page.goto("/holdings");
  const search = { name: "Search holdings", exact: true };
  await expect(page.getByRole("searchbox", search)).toBeVisible();
  // Start one request below the independent browser budget. Both pages must
  // use the real admission boundary before their speculative first read.
  await page.evaluate(() => {
    localStorage.setItem(
      "keel.holdings.reads.v1",
      JSON.stringify({
        day: Math.floor(Date.now() / 86400000),
        page: 59,
        position: 0,
        visibility: 12,
      }),
    );
  });
  let calls = 0;
  context.on("request", (req) => {
    if (new URL(req.url()).pathname === "/api/holdings-page") calls++;
  });
  await Promise.all([page.reload(), second.goto("/holdings")]);
  const message =
    "This browser reached its daily Holdings refresh limit. Try again after midnight UTC.";
  for (const tab of [page, second]) {
    await expect(
      tab.getByRole("searchbox", search).or(tab.getByText(message)),
    ).toBeVisible();
  }
  prove(
    test.info(),
    "Two tabs overspend the last daily read",
    "Real preload requests race across independent documents in one browser",
    calls,
    2,
    (value) => assert.equal(value, 1),
  );
  const paused = (await page.getByText(message).isVisible()) ? page : second;
  await expect(paused.getByText(message)).toBeVisible();
  await expectNoHorizontalOverflow(paused);
  if (savingReviewImages())
    await paused.screenshot({
      path: test.info().outputPath("holdings-limit.png"),
      animations: "disabled",
      scale: "css",
    });
  await page.clock.setFixedTime(new Date("2026-11-02T00:00:01Z"));
  await paused.getByRole("button", { name: "Try again" }).click();
  await expect(paused.getByRole("searchbox", search)).toBeVisible();
  expect(calls).toBe(2);
});

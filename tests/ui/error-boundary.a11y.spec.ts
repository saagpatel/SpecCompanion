import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

test("@a11y error boundary recovery screen", async ({ page }) => {
  await page.goto("/__error-boundary");

  await expect(page.getByRole("heading", { name: "Something went wrong" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Back to dashboard" })).toBeVisible();

  const results = await new AxeBuilder({ page }).analyze();
  const blockingViolations = results.violations.filter(
    (violation) => violation.impact === "critical" || violation.impact === "serious",
  );
  expect(blockingViolations).toEqual([]);
});

test("the focus goes to the heading, also when it fails again @a11y", async ({ page }) => {
  await page.goto("/__error-boundary");
  const heading = page.getByRole("heading", { name: "Something went wrong" });
  await expect(heading).toBeFocused();

  const again = page.getByRole("button", { name: "Try again" });
  await again.focus();
  await page.keyboard.press("Enter");
  await expect(heading).toBeFocused();
});

test("a page that failed to load comes back with Try again @a11y", async ({ page }) => {
  const log: string[] = [];
  page.on("console", (message) => log.push(message.text()));
  await page.route("**/src/pages/Settings.tsx*", (route) => route.abort(), { times: 1 });
  await page.goto("/settings");
  await expect(page.getByRole("alert")).toContainText("This page could not be loaded.");
  await expect.poll(() => log.join("\n")).toMatch(/Reason: .*dynamically imported module/);

  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("heading", { name: "Settings", level: 2 })).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
});

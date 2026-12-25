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

test("a page that failed to load comes back with Try again @a11y", async ({ page }) => {
  await page.route("**/src/pages/Settings.tsx*", (route) => route.abort(), { times: 1 });
  await page.goto("/settings");
  await expect(page.getByRole("alert")).toContainText("This page could not be loaded.");

  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("heading", { name: "Settings", level: 2 })).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
});

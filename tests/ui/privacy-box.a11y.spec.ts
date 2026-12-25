import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import outbound from "../../src/lib/outbound.json" with { type: "json" };

test("@a11y Settings says what is sent, to whom and when", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("link", { name: "Settings" }).click();

  const box = page.getByRole("region", { name: "What leaves this computer" });
  await expect(box).toBeVisible();
  for (const destination of outbound.destinations) {
    await expect(box).toContainText(destination.sends);
    await expect(box).toContainText(destination.host);
    await expect(box).toContainText(destination.when);
  }

  await expect(box).toContainText(outbound.note);

  const results = await new AxeBuilder({ page }).include("section").analyze();
  expect(results.violations).toEqual([]);
});

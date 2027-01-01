import { expect, test, type Page } from "@playwright/test";

const LONG_PATH =
  "/Users/example/work/clients/northern-lantern-company/repositories/2027/storefront-rebuild/lantern-shop-checkout";

async function createProject(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "New Project" }).click();
  await page.getByLabel("Project Name").fill("Lantern Shop");
  await page.getByLabel("Codebase Path").fill(LONG_PATH);
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.getByRole("heading", { name: "Lantern Shop" })).toBeVisible();
}

// A second stylesheet once redefined the theme's colours as bare numbers, which left every
// primary button without a background.
for (const colorScheme of ["light", "dark"] as const) {
  test(`@a11y theme colours reach the primary button (${colorScheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    await page.goto("/");
    const broken = await page.evaluate(() => {
      const root = getComputedStyle(document.documentElement);
      return [
        "primary",
        "primary-dark",
        "primary-light",
        "danger",
        "danger-dark",
        "success",
        "warning",
      ].filter((name) => !CSS.supports("color", root.getPropertyValue(`--color-${name}`).trim()));
    });
    expect(broken).toEqual([]);
    await expect(page.getByRole("button", { name: "New Project" })).toHaveCSS(
      "background-color",
      "rgb(91, 94, 234)",
    );
  });
}

test("@a11y a long folder path stays inside its card and keeps its end", async ({ page }) => {
  await createProject(page);
  const path = page.getByTitle(LONG_PATH);
  const card = page.getByRole("link", { name: /Lantern Shop/ });

  const cardBox = (await card.boundingBox())!;
  const pathBox = (await path.boundingBox())!;
  expect(pathBox.x + pathBox.width).toBeLessThanOrEqual(cardBox.x + cardBox.width);

  const shown = await path.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const text = element.querySelector("bdi")!.firstChild!;
    const edges = (start: number, end: number) => {
      const range = document.createRange();
      range.setStart(text, start);
      range.setEnd(text, end);
      return range.getBoundingClientRect();
    };
    const length = text.textContent!.length;
    return {
      cut: element.scrollWidth > element.clientWidth,
      endVisible: edges(length - 1, length).right <= box.right + 1,
      startHidden: edges(0, 1).left < box.left,
    };
  });
  expect(shown).toEqual({ cut: true, endVisible: true, startHidden: true });
});

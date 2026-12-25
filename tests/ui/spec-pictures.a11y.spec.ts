import { expect, test } from "@playwright/test";

test("@a11y opening a spec does not fetch the pictures in it", async ({ page }) => {
  const outside: string[] = [];
  await page.route(/pictures\.example/, (route) => {
    outside.push(route.request().url());
    return route.abort();
  });

  await page.goto("/");
  await page.getByRole("button", { name: "New Project" }).click();
  await page.getByLabel("Project Name").fill("Pictures");
  await page.getByLabel("Codebase Path").fill("/preview/javascript-fixture");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await page.getByRole("link", { name: /Pictures/ }).click();
  await page
    .getByLabel("Spec content")
    .fill(
      "# Spec\n\n- The system shall show a chart\n\n![A chart](https://pictures.example/a.png)\n\n[A link](https://pictures.example/page)\n",
    );
  await page.getByRole("button", { name: "Upload Spec" }).click();
  await page.getByRole("link", { name: /qa-spec\.md/ }).click();
  await page.getByRole("button", { name: "Source" }).click();

  await expect(page.getByText("[Picture not loaded: A chart]")).toBeVisible();
  await expect(page.getByRole("link", { name: "A link" })).toBeVisible();
  await page.waitForLoadState("networkidle");
  expect(outside).toEqual([]);
});

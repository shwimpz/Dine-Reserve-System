import { expect, test } from "@playwright/test";

for (const width of [320, 360, 820, 1366]) {
  test(`table preview at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 800 });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto("/");
    await expect(page.locator('script[src="/preview-assets/home.js"]')).toHaveCount(1);
    const date = page.getByLabel("Date", { exact: true });
    await expect(date).toHaveValue(/\d{4}-\d{2}-\d{2}/);
    await page.evaluate(() => document.fonts.ready);
    expect(await page.evaluate(() => document.body.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({ path: testInfo.outputPath("home.jpg"), quality: 75, fullPage: true });
    await page.getByRole("button", { name: "Dining info" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("Lunch");
    await page.keyboard.press("Escape");
    await date.fill((await date.getAttribute("max")) ?? "");
    await page.getByLabel("Time", { exact: true }).selectOption("1080");
    await page.getByLabel("Party size").selectOption("6");
    await page.getByRole("button", { name: "Find a table" }).click();
    await expect(dialog).toContainText("6 guests");
    await expect(dialog).toContainText("6:00 PM");
    await dialog.getByText("Back to search").click();
    await expect(dialog).toBeHidden();
    expect(errors).toEqual([]);
  });
}

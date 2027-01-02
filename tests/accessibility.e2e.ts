import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

test("accessible homepage and keyboard dialogs", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByLabel("Date", { exact: true })).toHaveValue(/\d{4}-/);
  async function audit() {
    const { violations } = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
      .analyze();
    expect.soft(violations.map((v) => [v.id, v.nodes.map((n) => n.target)])).toEqual([]);
  }
  await audit();
  for (const name of ["Dining info", "Find a table"]) {
    const trigger = page.getByRole("button", { name });
    await trigger.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog")).toBeVisible();
    await audit();
    await page.keyboard.press("Escape");
    await expect(trigger).toBeFocused();
  }
});

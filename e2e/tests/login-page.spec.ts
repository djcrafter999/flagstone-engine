import { expect, type Locator, test } from '@playwright/test';

/** WCAG contrast of an element's text on its own background, from the computed colours. */
const contrast = (el: Locator): Promise<number> =>
  el.evaluate((node) => {
    const light = (color: string): number => {
      const [r = 0, g = 0, b = 0] = (color.match(/[\d.]+/g) ?? []).map((v) => {
        const c = Number(v) / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const style = getComputedStyle(node);
    const [low = 0, high = 0] = [light(style.color), light(style.backgroundColor)].sort((a, b) => a - b);
    return (high + 0.05) / (low + 0.05);
  });

test("the login page's buttons are easy to read, and a game's own accent still applies", async ({ page }) => {
  await page.goto('/');
  const submit = page.locator('.tw-ui-login button:not(.tw-ui-link)').first();
  const link = page.locator('.tw-ui-login button.tw-ui-link').first();
  await expect(submit).toBeVisible();
  expect(await contrast(submit)).toBeGreaterThanOrEqual(4.5);
  await expect(link).toHaveCSS('color', 'rgb(106, 140, 255)');
  // The red button of the character list has the same white text.
  await submit.evaluate((el) => el.classList.add('tw-ui-danger'));
  expect(await contrast(submit)).toBeGreaterThanOrEqual(4.5);
  await submit.evaluate((el) => el.classList.remove('tw-ui-danger'));

  await page.addStyleTag({ content: '.tw-ui { --tw-ui-accent: #2a7a4a; }' });
  await expect(submit).toHaveCSS('background-color', 'rgb(42, 122, 74)');
  await expect(link).toHaveCSS('color', 'rgb(42, 122, 74)');
});

import { expect, test } from '@playwright/test';

test('readers can enlarge, pan, and refit a wide diagram on a narrow screen', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/dev/tutorials/first-dashboard/#what-you-will-build');
  const diagram = page.locator('.docs-diagram');
  const svg = diagram.locator(':scope > svg');
  const zoomIn = diagram.getByRole('button', { name: 'Zoom in' });
  const zoomOut = diagram.getByRole('button', { name: 'Zoom out' });
  await expect(zoomIn).toBeVisible();
  const viewBox = () =>
    svg.evaluate((el: SVGSVGElement) => {
      const { x, y, width, height } = el.viewBox.baseVal;
      return { x, y, width, height };
    });
  const fit = await viewBox();
  await zoomIn.click();
  await zoomIn.click();
  const enlarged = await viewBox();
  expect(enlarged.width).toBeLessThan(fit.width);

  const box = await svg.boundingBox();
  if (!box) throw new Error('Diagram is not visible');
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 45, y, { steps: 5 });
  await page.mouse.up();
  const panned = await viewBox();
  expect(panned.x).toBeLessThan(enlarged.x);
  expect(panned.width).toBe(enlarged.width);
  await zoomOut.click();
  expect((await viewBox()).width).toBeGreaterThan(panned.width);
  await diagram.getByRole('button', { name: 'Reset zoom' }).click();
  expect(await viewBox()).toEqual(fit);
  await expect(zoomOut).toBeDisabled();
});

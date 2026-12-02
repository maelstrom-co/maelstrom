import { expect, type Locator, test } from '@playwright/test';

test('keeps Chart space stable while voice connects, mutes and fails', async ({
  page,
}, testInfo) => {
  let microphoneRequests = 0;
  await page.exposeFunction('onMicrophoneRequested', () => {
    microphoneRequests++;
  });
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = () =>
      new Promise((_, reject) => {
        window.addEventListener(
          'test:reject-microphone',
          () => reject(new DOMException('No microphone', 'NotFoundError')),
          { once: true },
        );
        void (
          window as unknown as { onMicrophoneRequested(): Promise<void> }
        ).onMicrophoneRequested();
      });
  });
  await page.routeWebSocket('**/ws?*', () => {});
  await page.goto('/');
  await page.getByRole('button', { name: 'API key' }).click();
  await page
    .getByRole('textbox', { name: 'API key' })
    .fill('sk-test-dayline-dock-not-a-real-key-1234567890');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(() => microphoneRequests).toBe(1);

  const dock = page.locator('.connected-input');
  const band = page.locator('.demo-voice-band');
  const chart = page.locator('main.demo-main');
  const orb = dock.locator('.voice-orb');
  // Key save auto-starts voice; stop it to measure the keyed workspace at idle.
  await dock.getByRole('button', { name: 'End voice', exact: true }).click();
  await expect(orb).toHaveAttribute('data-state', 'idle');
  await page.evaluate(() =>
    window.dispatchEvent(new Event('test:reject-microphone')),
  );
  const initialDock = await dock.boundingBox();
  const initialChart = await chart.boundingBox();
  expect(initialDock).not.toBeNull();
  expect(initialChart).not.toBeNull();

  await orb.click();
  await expect.poll(() => microphoneRequests).toBe(2);
  const mute = dock.getByRole('button', {
    name: 'Mute microphone',
    exact: true,
  });
  await expect(mute).toBeEnabled();
  const connectingDock = await dock.boundingBox();
  const connectingChart = await chart.boundingBox();
  expect(connectingDock).toEqual(initialDock);
  expect(connectingChart).toEqual(initialChart);
  const measurements = {
    idle: { dock: initialDock, chart: initialChart },
    connecting: { dock: connectingDock, chart: connectingChart },
  };
  await page.screenshot({ path: testInfo.outputPath('dock-connecting.png') });

  // Click and focus scroll automatically, even when CSS disables user scrolling.
  if (!(await isInsideVoiceBand(mute))) {
    const bounds = await band.boundingBox();
    if (!bounds) throw new Error('Voice band has no layout box');
    await page.mouse.move(
      bounds.x + bounds.width - 8,
      bounds.y + bounds.height / 2,
    );
    await page.mouse.wheel(0, bounds.height);
    await expect
      .poll(() => isInsideVoiceBand(mute), {
        message: 'User scrolling exposes the full Mute target before clicking',
      })
      .toBe(true);
  }
  await expectTouchTarget(mute);
  await mute.click();
  const unmute = dock.getByRole('button', {
    name: 'Unmute microphone',
    exact: true,
  });
  await expect(unmute).toBeVisible();
  await expectTouchTarget(unmute);
  await unmute.click();
  const endVoice = dock.getByRole('button', { name: 'End voice', exact: true });
  await endVoice.focus();
  await expect(endVoice).toBeFocused();
  await expectTouchTarget(endVoice);
  expect(await isInsideVoiceBand(endVoice)).toBe(true);

  const input = page.locator('#demo-intent');
  await input.fill('Keep my typed draft after voice fails');
  await page.evaluate(() =>
    window.dispatchEvent(new Event('test:reject-microphone')),
  );
  const reconnect = dock.getByRole('button', {
    name: 'Reconnect',
    exact: true,
  });
  await expect(reconnect).toBeVisible();
  await reconnect.focus();
  await expectTouchTarget(reconnect);
  await expect(band.getByRole('alert')).toBeVisible();
  const alertOnTop = await band.getByRole('alert').evaluate((alert) => {
    const box = alert.getBoundingClientRect();
    const hit = document.elementFromPoint(
      box.x + box.width / 2,
      box.y + box.height / 2,
    );
    return hit !== null && alert.contains(hit);
  });
  expect(alertOnTop).toBe(true);

  await expect(input).toHaveValue('Keep my typed draft after voice fails');
  await expect(
    dock.getByRole('button', { name: 'Send', exact: true }),
  ).toBeEnabled();
  await expectTouchTarget(
    dock.getByRole('button', { name: 'Send', exact: true }),
  );
  await expectTouchTarget(
    dock.getByRole('button', { name: 'Start voice', exact: true }),
  );
  const failedDock = await dock.boundingBox();
  const failedChart = await chart.boundingBox();
  await testInfo.attach('dock-measurements', {
    body: JSON.stringify(
      { ...measurements, error: { dock: failedDock, chart: failedChart } },
      null,
      2,
    ),
    contentType: 'application/json',
  });
  await testInfo.attach('dock-after-voice-error', {
    body: await page.screenshot({
      path: testInfo.outputPath('dock-after-voice-error.png'),
    }),
    contentType: 'image/png',
  });
  expect(failedDock).toEqual(initialDock);
  expect(failedChart).toEqual(initialChart);
});

async function isInsideVoiceBand(control: Locator) {
  return control.evaluate((button) => {
    const outer = button.closest('.demo-voice-band')?.getBoundingClientRect();
    if (!outer) throw new Error('Voice control is outside the dock band');
    const inner = button.getBoundingClientRect();
    return (
      inner.top >= outer.top &&
      inner.bottom <= outer.bottom &&
      inner.left >= outer.left &&
      inner.right <= outer.right
    );
  });
}

async function expectTouchTarget(control: Locator) {
  const box = await control.boundingBox();
  expect(box?.width).toBeGreaterThanOrEqual(44);
  expect(box?.height).toBeGreaterThanOrEqual(44);
}

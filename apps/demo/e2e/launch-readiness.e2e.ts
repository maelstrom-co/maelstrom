import { expect, test, type Locator, type Page } from '@playwright/test';

async function stubExternalServices(page: Page): Promise<void> {
  const configuredOrigin = new URL(
    process.env.BASE_URL || 'http://127.0.0.1:4173',
  ).origin;
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== configuredOrigin) {
      await route.abort();
      return;
    }
    await route.continue();
  });
  await page.routeWebSocket('**/*', (socket) => socket.close());
}

async function installControlledMicrophone(page: Page): Promise<{
  requests: () => number;
  reject: () => Promise<boolean>;
}> {
  let requests = 0;
  await page.exposeFunction('onMicrophoneRequested', () => {
    requests++;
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
  return {
    requests: () => requests,
    reject: () =>
      page.evaluate(() => {
        return window.dispatchEvent(new Event('test:reject-microphone'));
      }),
  };
}

async function expectCenterHitTarget(control: Locator): Promise<void> {
  await control.scrollIntoViewIfNeeded();
  await expect
    .poll(() =>
      control.evaluate((element) => {
        const bounds = element.getBoundingClientRect();
        const x = bounds.x + bounds.width / 2;
        const y = bounds.y + bounds.height / 2;
        const hit = document.elementFromPoint(x, y);
        if (hit === element || element.contains(hit)) return 'target';
        const host = hit?.closest<HTMLElement>('[data-maelstrom-devtools]');
        const shadowHit = host?.shadowRoot?.elementFromPoint(x, y);
        const trigger = host?.shadowRoot?.querySelector('.trigger');
        const triggerBox = trigger?.getBoundingClientRect();
        return (
          `blocked by ${hit?.tagName.toLowerCase() ?? 'nothing'}` +
          (shadowHit ? ` / shadow ${shadowHit.tagName.toLowerCase()}` : '') +
          (triggerBox
            ? `; launcher ${Math.round(triggerBox.width)}x${Math.round(triggerBox.height)} at ${Math.round(triggerBox.x)},${Math.round(triggerBox.y)}`
            : '')
        );
      }),
    )
    .toBe('target');
}

async function inputContentWidth(control: Locator): Promise<number> {
  return control.evaluate((element) => {
    const style = getComputedStyle(element);
    return (
      element.clientWidth -
      Number.parseFloat(style.paddingLeft) -
      Number.parseFloat(style.paddingRight)
    );
  });
}

test('serves the hosted VAD runtime instead of the SPA fallback', async ({
  request,
}, testInfo) => {
  test.skip(
    testInfo.project.name === 'mobile',
    'Asset contract is viewport-neutral',
  );
  const documentResponse = await request.get('/');
  expect(documentResponse.headers()['cache-control']).toContain('no-cache');
  expect(documentResponse.headers()['content-security-policy']).toContain(
    "default-src 'self'",
  );
  expect(documentResponse.headers()['content-security-policy']).toContain(
    'wss://*.maelstrom-dev.workers.dev',
  );
  const html = await documentResponse.text();
  const fingerprintedAsset = html.match(/\/assets\/index-[^"']+\.js/)?.[0];
  expect(fingerprintedAsset).toBeDefined();
  const fingerprintedResponse = await request.get(fingerprintedAsset ?? '');
  expect(fingerprintedResponse.headers()['cache-control']).toContain(
    'max-age=31536000',
  );
  const assets = [
    { path: '/vad-web/ort-wasm-simd-threaded.mjs', minBytes: 20_000 },
    { path: '/vad-web/ort-wasm-simd-threaded.wasm', minBytes: 13_000_000 },
    { path: '/vad-web/silero_vad_legacy.onnx', minBytes: 1_700_000 },
    { path: '/vad-web/vad.worklet.bundle.min.js', minBytes: 2_200 },
  ];

  for (const asset of assets) {
    const response = await request.get(asset.path);
    expect(response.ok()).toBe(true);
    expect((await response.body()).byteLength).toBeGreaterThan(asset.minBytes);
    expect(response.headers()['cache-control']).toContain('max-age=3600');
  }
});

test('allows pre-roll AudioWorklet and VAD WebAssembly under hosted CSP', async ({
  page,
}, testInfo) => {
  test.skip(
    testInfo.project.name === 'mobile',
    'AudioWorklet CSP is viewport-neutral',
  );
  await page.goto('/');

  const result = await page.evaluate(async () => {
    const context = new AudioContext();
    const moduleUrl = URL.createObjectURL(
      new Blob(
        [
          'registerProcessor("maelstrom-csp-probe", class extends AudioWorkletProcessor { process() { return true; } })',
        ],
        { type: 'text/javascript' },
      ),
    );
    try {
      await context.audioWorklet.addModule(moduleUrl);
      await WebAssembly.compile(
        new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]),
      );
      return 'loaded';
    } catch (error) {
      return error instanceof Error
        ? `${error.name}: ${error.message}`
        : 'failed';
    } finally {
      URL.revokeObjectURL(moduleUrl);
      await context.close();
    }
  });

  expect(result).toBe('loaded');
});

test('loads the keyless workspace cleanly without horizontal overflow', async ({
  page,
}) => {
  const consoleProblems: string[] = [];
  const pageErrors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error' || message.type() === 'warning') {
      consoleProblems.push(message.text());
    }
  });
  page.on('pageerror', (error) => pageErrors.push(error.message));

  await page.goto('/');
  await expect(page).toHaveTitle('Dayline, powered by Maelstrom');
  await expect(
    page.getByRole('heading', { level: 1, name: 'Dayline' }),
  ).toBeVisible();
  const badge = page.getByRole('link', { name: 'Powered by Maelstrom' });
  await expect(badge).toBeVisible();
  expect((await badge.getByRole('img').boundingBox())?.height).toBe(28);
  await expect(page.getByText('Sample app')).toBeVisible();
  await expect(
    page.getByText("Maelstrom uses Dayline's own Vessels"),
  ).toBeVisible();
  await expect(
    page.getByText('Try adding tasks, writing journal entries'),
  ).toBeVisible();
  const hostAppBounds = await page
    .getByText("Maelstrom uses Dayline's own Vessels")
    .boundingBox();
  const keyButtonBounds = await page
    .getByRole('button', { name: 'Start interactive demo' })
    .boundingBox();
  expect(hostAppBounds?.y ?? Infinity).toBeLessThan(
    keyButtonBounds?.y ?? -Infinity,
  );
  const voiceSummary = page.locator('summary').filter({ hasText: 'Voice' });
  await expect(voiceSummary).toContainText('GPT-Live');
  await voiceSummary.click();
  await page.getByRole('button', { name: 'OpenAI Realtime' }).click();
  await expect(
    page.getByText('OpenAI Realtime', { exact: true }),
  ).toBeVisible();
  await expect(page.getByText('DAY VIEW')).toBeVisible();
  await expect(page.getByText('Tasks', { exact: true })).toBeVisible();
  const intentInput = page.getByPlaceholder('What would you like to do?');
  await expect(intentInput).toBeVisible();
  const inputBounds = await intentInput.boundingBox();
  const viewport = page.viewportSize();
  expect(
    (inputBounds?.y ?? Infinity) + (inputBounds?.height ?? 0),
  ).toBeLessThanOrEqual(viewport?.height ?? 0);
  const { clientWidth, scrollWidth } = await page.evaluate(() => ({
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
  }));
  expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
  await page.evaluate(() =>
    window.scrollTo(0, document.documentElement.scrollHeight),
  );
  const previewBounds = await page.locator('.preview-tasks').boundingBox();
  const composerBounds = await page.locator('.keyless-input').boundingBox();
  expect(
    (previewBounds?.y ?? Infinity) + (previewBounds?.height ?? 0),
  ).toBeLessThanOrEqual(composerBounds?.y ?? 0);
  expect(consoleProblems).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test('keeps the interactive Chart nonzero on a short viewport', async ({
  page,
}, testInfo) => {
  const microphone = await installControlledMicrophone(page);
  await stubExternalServices(page);
  const widths = testInfo.project.name === 'mobile' ? [320, 360, 390] : [1_440];
  await page.setViewportSize({ width: widths[0] ?? 1_440, height: 300 });
  await page.goto('/');

  const keylessComposer = page.getByPlaceholder('What would you like to do?');
  const addKey = page.getByRole('button', { name: 'Add key' });
  const devtoolsTrigger = page.getByRole('button', {
    name: 'Open Maelstrom Devtools',
  });
  for (const width of widths) {
    await page.setViewportSize({ width, height: 300 });
    await expect(keylessComposer).toBeVisible();
    await expect(page.locator('[data-maelstrom-devtools]')).toHaveCount(1);
    if (testInfo.project.name === 'mobile') {
      await expect(devtoolsTrigger).toBeVisible();
      const launcherBounds = await devtoolsTrigger.boundingBox();
      expect(launcherBounds?.width).toBe(44);
      expect(launcherBounds?.height).toBe(44);
    }
    await expectCenterHitTarget(keylessComposer);
    await expectCenterHitTarget(addKey);
    expect(
      await inputContentWidth(keylessComposer),
      `keyless input content width at ${width}px`,
    ).toBeGreaterThanOrEqual(64);
    await keylessComposer.fill('reachable keyless composer');
  }
  await keylessComposer.click();
  await addKey.click();
  const apiKeyInput = page.getByRole('textbox', { name: 'API key' });
  await expect(apiKeyInput).toBeVisible();
  await apiKeyInput.fill('sk-test-short-viewport-not-a-real-key-1234567890');
  await page.getByRole('button', { name: 'Save' }).click();

  const calendar = page.locator('[data-instance-id="calendar-main"]');
  const chart = page.locator('.chart-wrapper');
  const composer = page.locator('.connected-input');
  await expect(calendar).toBeAttached();
  await expect(composer).toBeAttached();

  await expect.poll(microphone.requests).toBe(1);
  const activeVoice = page.getByRole('button', { name: 'End voice' });
  await expect(activeVoice).toBeVisible();
  await activeVoice.click();
  await microphone.reject();

  const intentInput = page.getByPlaceholder('What would you like to do?');
  const voiceOrb = page.getByRole('button', { name: 'Start voice' });
  const send = page.getByRole('button', { name: 'Send' });
  await expect(intentInput).toBeVisible();
  await expect(voiceOrb).toHaveAttribute('data-state', 'idle');
  for (const width of widths) {
    await page.setViewportSize({ width, height: 300 });
    const chartBounds = await chart.boundingBox();
    const composerBounds = await composer.boundingBox();
    expect(chartBounds?.height).toBeGreaterThan(0);
    expect(composerBounds?.height).toBeGreaterThan(0);
    expect(
      (composerBounds?.y ?? Infinity) + (composerBounds?.height ?? 0),
    ).toBeLessThanOrEqual(300);
    expect(
      await inputContentWidth(intentInput),
      `connected input content width at ${width}px`,
    ).toBeGreaterThanOrEqual(64);
    await intentInput.fill('reachable composer');
    await expect(send).toBeEnabled();
    await expectCenterHitTarget(send);
    await expectCenterHitTarget(voiceOrb);
    expect((await voiceOrb.boundingBox())?.width).toBeGreaterThanOrEqual(44);
  }
  await voiceOrb.click();
  await expect.poll(microphone.requests).toBe(2);
  const endVoice = page.getByRole('button', { name: 'End voice' });
  await expect(endVoice).toBeVisible();
  await expectCenterHitTarget(endVoice);
  await endVoice.click();
  await microphone.reject();
});

test('contains drawer focus and restores the invoking control', async ({
  page,
}) => {
  await page.goto('/');
  const trigger = page.getByRole('button', { name: 'API key' });
  await trigger.click();
  const input = page.getByRole('textbox', { name: 'API key' });
  await expect(input).toBeFocused();

  await page.keyboard.press('Shift+Tab');
  await expect(page.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await page.keyboard.press('Escape');

  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(trigger).toBeFocused();
});

test('shows a visible seeded workspace after adding a key', async ({
  page,
}) => {
  const consoleErrors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });

  await page.goto('/');
  const apiKeyInput = page.getByRole('textbox', { name: 'API key' });
  if (!(await apiKeyInput.isVisible())) {
    try {
      await page
        .getByRole('button', { name: 'API key' })
        .click({ timeout: 5_000 });
    } catch (error) {
      if (!(await apiKeyInput.isVisible())) throw error;
    }
  }
  await apiKeyInput.fill('sk-test-launch-readiness-not-a-real-key-1234567890');
  await page.getByRole('button', { name: 'Save' }).click();

  await expect(
    page.getByRole('status', { name: 'Connection status: connected' }),
  ).toBeVisible();

  const calendar = page.locator('[data-instance-id="calendar-main"]');
  const tasks = page.locator('[data-instance-id="tasks-main"]');
  await expect(calendar).toBeVisible();
  await expect(tasks).toBeVisible();
  const bounds = await calendar.boundingBox();
  expect(bounds?.height).toBeGreaterThan(0);
  const connectedInput = page.getByPlaceholder('What would you like to do?');
  const voiceOrb = page.getByRole('button', { name: 'Start voice' });
  const orbBounds = await voiceOrb.boundingBox();
  expect(orbBounds?.width).toBeGreaterThanOrEqual(44);
  expect(orbBounds?.height).toBeGreaterThanOrEqual(44);
  const composerBounds = await page.locator('.connected-input').boundingBox();
  const inputBounds = await connectedInput.boundingBox();
  const viewport = page.viewportSize();
  const chartBounds = await page.locator('.chart-wrapper').boundingBox();
  expect(chartBounds?.height).toBeGreaterThan(
    composerBounds?.height ?? Infinity,
  );
  expect(
    (composerBounds?.y ?? Infinity) + (composerBounds?.height ?? 0),
  ).toBeLessThanOrEqual(viewport?.height ?? 0);
  expect(
    (inputBounds?.y ?? Infinity) + (inputBounds?.height ?? 0),
  ).toBeLessThanOrEqual(viewport?.height ?? 0);
  expect(
    consoleErrors.filter(
      (message) =>
        message.includes('Hydration failed') ||
        message.includes('Minified React error #418'),
    ),
  ).toEqual([]);
  expect(
    consoleErrors.filter((message) => message.includes('current.rows')),
  ).toEqual([]);
});

test('keeps the shop tab title separate from Dayline', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name === 'mobile', 'Title is viewport-neutral');
  await page.goto('/shop');
  await expect(
    page.getByRole('heading', { name: 'Maelstrom Pet Shop' }),
  ).toBeVisible();
  await expect(page).toHaveTitle('Maelstrom Demo');
});

test('offers work-focused suggestions on the populated screen', async ({
  page,
}, testInfo) => {
  // Saving the first key auto-starts voice. Without a microphone it fails and
  // shows its alert above the dock, which must not cover the chips.
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = () =>
      Promise.reject(new DOMException('No microphone', 'NotFoundError'));
  });
  await page.goto('/');
  const apiKeyInput = page.getByRole('textbox', { name: 'API key' });
  if (!(await apiKeyInput.isVisible())) {
    await page.getByRole('button', { name: 'API key' }).click();
  }
  await apiKeyInput.fill('sk-test-suggestion-chips-not-a-real-key-1234567890');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(
    page.locator('[data-instance-id="calendar-main"]'),
  ).toBeVisible();

  const band = page.getByTestId('suggestion-chip-band');
  const suggestions = band.getByRole('list', { name: 'Suggestions' });
  await expect(
    suggestions.getByRole('button', {
      name: 'Move the design review',
    }),
  ).toBeVisible({ timeout: 15_000 });
  await expect(suggestions.getByRole('button')).toHaveCount(3);
  expect((await band.boundingBox())?.height).toBe(32);
  await expect(
    page.locator('.connected-input').getByRole('alert'),
  ).toBeVisible();

  const note = 'Try adding tasks, writing journal entries or moving events.';
  if (testInfo.project.name === 'mobile') {
    const info = band.getByRole('button', { name: 'What you can do' });
    await expect(info).toBeVisible();
    const infoBounds = await info.boundingBox();
    expect(
      (infoBounds?.x ?? Infinity) + (infoBounds?.width ?? 0),
    ).toBeLessThanOrEqual(page.viewportSize()?.width ?? 0);
    await info.click();
    const popup = band.getByText(note);
    await expect(popup).toBeVisible();
    const popupOnTop = await popup.evaluate((element) => {
      const { left, top, width, height } = element.getBoundingClientRect();
      const hit = document.elementFromPoint(left + width / 2, top + height / 2);
      return hit !== null && element.contains(hit);
    });
    expect(popupOnTop).toBe(true);
    await info.click();
    await expect(band.getByText(note)).toBeHidden();
    await expect(info).toHaveAttribute('aria-expanded', 'false');

    await info.focus();
    await page.keyboard.press('Enter');
    await expect(band.getByText(note)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(band.getByText(note)).toBeHidden();
    await expect(info).toBeFocused();
    await expect(info).toHaveAttribute('aria-expanded', 'false');
  } else {
    await expect(band.getByText(note)).toBeVisible();
  }

  await suggestions
    .getByRole('button', { name: 'Move the design review' })
    .click();
  const intent = page.locator('#demo-intent');
  await expect(intent).toHaveValue('Move the design review to 11:00');
  await expect(intent).toBeFocused();

  const { clientWidth, scrollWidth } = await page.evaluate(() => ({
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
  }));
  expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
});

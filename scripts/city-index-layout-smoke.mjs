import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';

// 使用独立浏览器上下文，避免读取或改动用户真实的足迹及想去列表。
// 新疆同时包含短城市名、长自治州名称和 24 个索引项，适合检查挤压与滚动。
const baseUrl = process.env.TRAVEL_TEST_URL ?? 'http://127.0.0.1:5173/';
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true,
});

try {
  const page = await browser.newPage();
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.addInitScript(() => {
    localStorage.setItem('zhouyou-onboarding-completed-v1', '1');
    // 与问题截图使用同一套手账风格，便于人工对照修复效果。
    localStorage.setItem('travel-appearance', 'journal');
  });
  await page.setViewportSize({ width: 1912, height: 948 });
  await page.goto(baseUrl, { waitUntil: 'networkidle' });
  await page.getByRole('tab', { name: /^全部/ }).click();
  await page.locator('.province-list button').filter({ hasText: '新疆' }).click();
  await page.locator('.city-list-row').first().waitFor();

  // 同时保留未去、想去、已去三种状态，确认星标出现和消失都不会挤压布局。
  const firstRow = page.locator('.city-list-row').first();
  await firstRow.locator('.city-wish-btn').click();
  await firstRow.locator('.city-wish-btn.is-active').waitFor();
  const secondRow = page.locator('.city-list-row').nth(1);
  await secondRow.locator('button').first().click();
  await secondRow.locator('button.is-visited').waitFor();
  assert.equal(await secondRow.locator('.city-wish-btn').count(), 0);

  for (const [width, height] of [[1912, 948], [1280, 720], [900, 700], [850, 900], [768, 900], [390, 844], [361, 780], [320, 780]]) {
    await page.setViewportSize({ width, height });
    // 等待一次布局和绘制，避免在媒体查询尚未绘制时截取结果。
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const screenshotPath = path.join(os.tmpdir(), `zhouyou-city-index-${width}.png`);
    await page.screenshot({ path: screenshotPath, fullPage: true });
    const layout = await page.locator('.city-list').evaluate((list) => {
      const rows = [...list.querySelectorAll('.city-list-row')];
      return {
        width: list.clientWidth,
        scrollWidth: list.scrollWidth,
        documentWidth: document.documentElement.clientWidth,
        documentScrollWidth: document.documentElement.scrollWidth,
        rows: rows.map((row) => {
          const mainButton = row.querySelector('button');
          const wishButton = row.querySelector('.city-wish-btn');
          const name = row.querySelector('.city-name');
          const rowBounds = row.getBoundingClientRect();
          const mainBounds = mainButton.getBoundingClientRect();
          const nameBounds = name.getBoundingClientRect();
          const arrowBounds = row.querySelector('.city-arrow').getBoundingClientRect();
          const wishBounds = wishButton?.getBoundingClientRect();
          return {
            name: name.textContent,
            nameWidth: nameBounds.width,
            nameHeight: nameBounds.height,
            lineHeight: parseFloat(getComputedStyle(name).lineHeight),
            mainFits: mainBounds.left >= rowBounds.left - 1 && mainBounds.right <= rowBounds.right + 1,
            nameFits: nameBounds.left >= mainBounds.left && nameBounds.right <= arrowBounds.left + 1,
            wishFits: !wishBounds || (wishBounds.left >= mainBounds.right && wishBounds.right <= rowBounds.right + 1),
            wishWidth: wishBounds?.width,
          };
        }),
      };
    });
    assert.ok(layout.scrollWidth <= layout.width + 1, `${width}px city list scrolls horizontally: ${JSON.stringify(layout)}`);
    assert.ok(layout.documentScrollWidth <= layout.documentWidth + 1, `${width}px document scrolls horizontally`);
    assert.ok(layout.rows.length >= 20, 'Expected the full Xinjiang city index');
    for (const row of layout.rows) {
      assert.ok(row.mainFits && row.nameFits && row.wishFits, `${width}px overlapping controls: ${JSON.stringify(row)}`);
      assert.ok(row.nameWidth >= 24, `${width}px city name is squeezed: ${JSON.stringify(row)}`);
      assert.ok(row.nameHeight <= row.lineHeight + 1, `${width}px city name wraps vertically: ${JSON.stringify(row)}`);
      if (row.wishWidth !== undefined) assert.ok(row.wishWidth <= 38, `${width}px wishlist button stretches`);
    }
    console.log(`PASS ${width}×${height}: ${layout.rows.length} cities; no overlap or horizontal overflow. Screenshot: ${screenshotPath}`);
  }

  // 再次切换想去星标并核对状态，确保布局修复没有影响原来的交互。
  await firstRow.locator('.city-wish-btn').click();
  await page.waitForFunction(() => !document.querySelector('.city-list-row .city-wish-btn')?.classList.contains('is-active'));
  assert.deepEqual(pageErrors, []);
} finally {
  await browser.close();
}

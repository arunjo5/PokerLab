import { test, expect } from '@playwright/test';

const layouts = [
  { name: 'phone', width: 375, height: 780, touch: true },
  { name: 'desktop', width: 1280, height: 900, touch: false },
];

const pages = ['/', '/calculator', '/replayer', '/solver', '/training', '/analytics',
  '/analytics/review', '/analytics/leaks', '/analytics/performance', '/analytics/opponents',
  '/analytics/bankroll', '/library', '/pricing', '/demo', '/help', '/contact', '/about',
  '/privacy', '/terms', '/updates', '/account'];

async function settled(page) {
  await expect(page.locator('.site-header')).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
}

function deal(number, name, id = 'guest-' + number) {
  return {
    id: 'sample-' + number, number, gameType: 'th', smallBlind: 50, bigBlind: 100, dealerSeat: 0,
    startedAt: '2025-09-18T10:00:00Z',
    players: [
      { seat: 0, id, name, hand: ['Kh', 'Kd'], stack: 5000 },
      { seat: 1, id: 'bb', name: 'Chris', stack: 5000 },
    ],
    events: [{ payload: { type: 11, seat: 0 } }, { payload: { type: 10, seat: 1, value: 100 } }],
  };
}

async function importHands(page, data, click) {
  await page.goto('/analytics/bankroll');
  await click(page.getByRole('button', { name: 'Import ledger', exact: true }).first());
  const dialog = page.getByRole('dialog', { name: 'Import hand history' });
  await dialog.locator('input[type=file]').first().setInputFiles({
    name: 'hands.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data)),
  });
  await click(dialog.locator('summary').filter({ hasText: 'Match players' }));
  return dialog;
}

async function checkMenu(page, control, theme) {
  const menu = page.getByRole('listbox');
  await expect(menu).toBeVisible();
  await expect(control).toHaveAttribute('aria-expanded', 'true');
  const bounds = await menu.boundingBox(), trigger = await control.boundingBox();
  const { width, height } = page.viewportSize();
  expect(bounds.x).toBeGreaterThanOrEqual(7);
  expect(bounds.y).toBeGreaterThanOrEqual(7);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(width - 7);
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(height - 7);
  expect(bounds.y + bounds.height <= trigger.y - 5 ||
    bounds.y >= trigger.y + trigger.height + 5).toBe(true);
  await expect(menu).toHaveCSS('background-color', theme === 'light' ? 'rgb(255, 254, 251)' : 'rgb(25, 28, 32)');
  const chosen = menu.getByRole('option', { selected: true });
  await expect(chosen).toHaveCSS('color', theme === 'light' ? 'rgb(128, 104, 68)' : 'rgb(197, 174, 137)');
  await expect(chosen.locator('svg')).toBeVisible();
  return menu;
}

for (const { name, width, height, touch } of layouts) {
  test.describe(name, () => {
    test.use({ viewport: { width, height }, hasTouch: touch, isMobile: touch });
    const click = item => touch ? item.tap() : item.click();

    for (const theme of ['dark', 'light']) {
      test('training menus in ' + theme, async ({ page }) => {
        await page.addInitScript(t => localStorage.setItem('holdem_theme_v1', t), theme);
        await page.goto('/training');
        await settled(page);
        await click(page.getByRole('button', { name: /Equity trainer/ }));
        const timer = page.getByRole('combobox', { name: 'Time per hand' });
        await click(timer);
        const menu = await checkMenu(page, timer, theme);
        await expect(menu).toHaveScreenshot(name + '-' + theme + '-time.png');
        await click(menu.getByRole('option', { name: '30 seconds' }));
        await expect(timer).toHaveText('30 seconds');
        await expect(menu).toHaveCount(0);
        await click(page.getByRole('button', { name: /Exploit trainer/ }));
        const opponent = page.getByRole('combobox', { name: 'Opponent', exact: true });
        await click(opponent);
        await checkMenu(page, opponent, theme);
        await opponent.press('End');
        await opponent.press('Escape');
        await expect(menu).toHaveCount(0);
        await expect(opponent).toHaveText('Calling station');
        await expect(opponent).toBeFocused();
        await opponent.press('b');
        await opponent.press('Enter');
        await expect(opponent).toHaveText('Balanced');
        const clipped = await page.locator('.tr-session-fields .dropdown-label').evaluateAll(labels =>
          labels.filter(e => e.scrollWidth > e.clientWidth + 1).map(e => e.textContent));
        expect(clipped).toEqual([]);
        const caret = await timer.locator('svg').boundingBox(), box = await timer.boundingBox();
        expect((box.x + box.width) - (caret.x + caret.width)).toBeGreaterThanOrEqual(10);
      });
    }

    test('a ledger picker stays inside the modal and above the other fields', async ({ page }) => {
      await page.goto('/analytics/bankroll');
      await click(page.getByRole('button', { name: 'Import ledger', exact: true }).first());
      const dialog = page.getByRole('dialog', { name: 'Import hand history' });
      const csv = 'player_nickname,player_id,session_start_at,session_end_at,buy_in,buy_out,stack,net\n' +
        'Alex,player1,2026-05-14T20:30:00Z,2026-05-14T21:00:00Z,5000,5700,0,700';
      await dialog.locator('input[type=file]').first().setInputFiles({
        name: 'ledger.csv', mimeType: 'text/csv', buffer: Buffer.from(csv),
      });
      const unit = dialog.getByRole('combobox', { name: 'Unit' });
      await click(unit);
      await checkMenu(page, unit, 'dark');
      await click(dialog.getByRole('option', { name: 'Chips' }));
      await expect(unit).toHaveText('Chips');
      await expect(dialog.getByRole('combobox', { name: 'Ledger amounts' })).toHaveCount(0);
      await click(unit);
      await unit.press('Escape');
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole('listbox')).toHaveCount(0);
    });

    test('the profile picker fits and excludes players who sat together', async ({ page }) => {
      const hands = [deal(1, 'James'), deal(2, 'Jimmy')];
      const dialog = await importHands(page, { hands }, click);
      const james = dialog.getByRole('combobox', { name: 'Profile for James' });
      const label = james.locator('.dropdown-label');
      await expect(label).toBeVisible();
      expect(await label.evaluate(e => e.scrollWidth <= e.clientWidth + 1)).toBe(true);
      await click(james);
      const menu = await checkMenu(page, james, 'dark');
      await expect(menu.getByRole('option', { name: /Chris/ })).toHaveCount(0);
      await click(menu.getByRole('option', { name: /Jimmy/ }));
      await expect(james).toContainText('Jimmy');
    });

    test('pages fit the viewport without browser-native selects', async ({ page }) => {
      test.setTimeout(120000);
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      for (const path of pages) {
        await test.step(path, async () => {
          await page.goto(path);
          await settled(page);
          await expect(page.locator('select')).toHaveCount(0);
          const contentWidth = await page.evaluate(() => document.documentElement.scrollWidth);
          expect(contentWidth).toBeLessThanOrEqual(width + 1);
        });
      }
      expect(errors).toEqual([]);
    });
  });
}

// Local Pro writes only under Playwright's per-run output folder.
test('guest IDs and whole-table stats survive linking, renaming, unlinking and overlapping logs', async ({ page }) => {
  const click = item => item.click();
  const button = name => page.getByRole('button', { name, exact: typeof name === 'string' });
  async function pick(name, label) {
    await page.getByRole('combobox', { name }).click();
    await page.getByRole('option', { name: label }).click();
  }
  async function manage(name) {
    await page.goto('/analytics/opponents');
    await page.locator('summary').filter({ hasText: 'Manage players' }).click();
    await pick('Manage player', name);
  }

  const hands = [deal(3, 'Me', 'owner'), deal(4, 'Rejoin'), deal(5, 'Ray'), deal(6, 'Raymond')];
  const dialog = await importHands(page, { hands, playerId: 'owner' }, click);
  await dialog.getByLabel('Display name for Me', { exact: true }).fill('Alex');
  await pick('Profile for Rejoin', /Same as Alex/);
  await button(/Alex.*2 hands/).click();
  await expect(page.getByText(/0 of 2 hands in library/)).toBeVisible();
  await button('Save session').click();
  const modal = page.getByRole('dialog', { name: 'Save session' });
  await modal.getByLabel('Statistics only').check();
  await modal.getByRole('button', { name: 'Save session' }).click();
  await expect(page.getByText(/4 added · 0 already tracked/)).toBeVisible();
  await page.reload();
  await expect(page.getByText('0 of 2 hands available to replay')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Session score' })).toBeVisible();

  await manage(/^Ray ·/);
  await pick('Merge with', /Raymond/);
  await button('Merge profiles').click();
  await button('Confirm').click();
  await expect(page.getByText('3 profiles')).toBeVisible();
  await manage(/^Ray ·/);
  await page.getByLabel('Display name', { exact: true }).fill('Ron');
  await button('Rename').click();
  await expect(page.locator('.pl-people .dropdown').first()).toContainText('Ron');
  await manage(/^Ron ·/);
  await expect(button('Unlink ID')).toHaveCount(2);
  await button('Unlink ID').last().click();
  await button('Confirm').click();
  await expect(page.getByText('4 profiles')).toBeVisible();

  await importHands(page, { hands: [...hands, deal(7, 'Ray')] }, click);
  await button('Maybe: Ron?').click();
  await button(/Study opponents only/).click();
  await expect(page.getByText(/Observation only\. This table/)).toBeVisible();
  await expect(button('Save hands')).toHaveCount(0);
  await button('Save player stats').click();
  await expect(page.getByText('1 added · 4 already tracked')).toBeVisible();
  await manage(/^Ron ·/);
  await expect(button('Unlink ID')).toHaveCount(2);
  await pick('Result unit', /Cash/);
  await page.getByText('Change opponent').click();
  await expect(button('Chris 5 hands')).toBeVisible();
  await expect(button('Ron 2 hands')).toBeVisible();
  await expect(button('Raymond 1 hand')).toBeVisible();
  await expect(button(/Alex.*hands/)).toHaveCount(0);
});

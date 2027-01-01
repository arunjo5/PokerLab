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
  const { width, height } = page.viewportSize();
  // Late content can move both between the two measurements.
  await expect(async () => {
    const bounds = await menu.boundingBox(), trigger = await control.boundingBox();
    expect(bounds.x).toBeGreaterThanOrEqual(7);
    expect(bounds.y).toBeGreaterThanOrEqual(7);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(width - 7);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(height - 7);
    expect(bounds.y + bounds.height <= trigger.y - 5 ||
      bounds.y >= trigger.y + trigger.height + 5).toBe(true);
  }).toPass({ timeout: 5000 });
  await expect(menu).toHaveCSS('background-color', theme === 'light' ? 'rgb(255, 254, 251)' : 'rgb(25, 28, 32)');
  const chosen = menu.getByRole('option', { selected: true });
  await expect(chosen).toHaveCSS('color', theme === 'light' ? 'rgb(128, 104, 68)' : 'rgb(197, 174, 137)');
  await expect(chosen.locator('svg')).toBeVisible();
  return menu;
}

test('an open menu follows its button when content above it grows', async ({ page }) => {
  // In a lower window the menu opens above its button, where this can't go wrong.
  await page.setViewportSize({ width: 1280, height: 1200 });
  await page.goto('/training');
  await settled(page);
  await expect(page.getByRole('heading', { name: 'Today’s practice' })).toBeVisible();
  await page.getByRole('button', { name: /Equity trainer/ }).click();
  const timer = page.getByRole('combobox', { name: 'Time per hand' });
  await timer.click();
  const { y } = await timer.boundingBox();
  await page.locator('.tr-dashboard').evaluate(el => { el.style.paddingTop = '120px'; });
  expect((await timer.boundingBox()).y).toBe(y + 120);
  await checkMenu(page, timer, 'dark');
});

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

    test('an answer that was taken back no longer looks chosen', async ({ page }) => {
      await page.goto('/training');
      await click(page.getByRole('button', { name: /^Range reading/ }).first());
      await click(page.getByRole('button', { name: 'Start training' }));
      const options = page.getByRole('group', { name: 'Choose all that apply' }).getByRole('button');
      const background = await options.nth(1).evaluate(e => getComputedStyle(e).backgroundColor);
      await click(options.nth(0));
      await click(options.nth(1));
      await expect(options.nth(1)).not.toHaveCSS('background-color', background);
      await click(options.nth(1));
      await expect(options.nth(1)).toHaveAttribute('aria-pressed', 'false');
      await expect(options.nth(1)).toHaveCSS('background-color', background);
    });

    for (const saved of [true, false]) {
      test('the exercises stay in place when today’s practice has loaded ' + (saved ? 'with' : 'without') + ' saved hands', async ({ page }) => {
        let release;
        const held = new Promise(resolve => { release = resolve; });
        await page.route('**/api/stats/review*', async route => {
          await held;
          await (saved ? route.continue() : route.fulfill({ json: { hands: [], previewLimit: null, nextCursor: null } }));
        });
        await page.goto('/training');
        await settled(page);
        await expect(page.getByText('Preparing today’s practice…')).toBeVisible();
        const tile = page.getByRole('button', { name: /Equity trainer/ });
        const { y } = await tile.boundingBox();
        release();
        await expect(page.getByRole('heading', { name: 'Today’s practice' })).toBeVisible();
        expect((await tile.boundingBox()).y).toBe(y);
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

test('a drag that ends outside the range picker keeps the painted hands', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/calculator');
  await settled(page);
  await page.getByRole('button', { name: 'Deal cards to Player 1' }).click();
  const dialog = page.getByRole('dialog', { name: 'Player 1' });
  await dialog.getByRole('button', { name: 'Range', exact: true }).click();
  const hand = dialog.getByRole('button', { name: 'AKo', exact: true });
  const cell = await hand.boundingBox(), picker = await dialog.boundingBox();
  const y = cell.y + cell.height / 2;
  await page.mouse.move(cell.x + 5, y);
  await page.mouse.down();
  await page.mouse.move(picker.x + picker.width + 15, y, { steps: 40 });
  await page.mouse.up();
  await expect(hand).toHaveAttribute('aria-pressed', 'true');
});

test('tables are scaled before they are first shown', async ({ page }) => {
  await page.addInitScript(() => {
    window.tableWidths = [];
    const look = () => {
      const table = document.querySelector('.stage-scaler, .replay-stage-scaler');
      if (table) window.tableWidths.push(table.offsetWidth);
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
  // the first, uncompressed link format
  const seats = ['BTN', 'BB'].map(pos => ({ name: '', stack: 200, pos, cards: null }));
  const replay = '/#r=' + Buffer.from(JSON.stringify({ s: { sb: 1, bb: 2, ante: 0, seats }, a: [], b: [] })).toString('base64url');
  for (const width of [390, 768]) {
    await page.setViewportSize({ width, height: 760 });
    for (const path of ['/calculator', replay, '/calculator', replay, '/calculator', replay]) {
      await page.goto(path);
      await expect(page.locator('.stage-scaler, .replay-stage-scaler')).toBeVisible();
      await settled(page);
      expect(Math.max(...await page.evaluate(() => window.tableWidths))).toBeLessThanOrEqual(width);
    }
  }
});

test('a phone page holds still while the account loads', async ({ page }) => {
  // Holds back the answers until the returned function is called.
  async function hold(url) {
    let release;
    const gate = new Promise(done => { release = done; });
    await page.route(url, async route => { await gate; await route.continue(); });
    return release;
  }
  const top = selector => page.locator(selector).evaluate(el => el.getBoundingClientRect().top + window.scrollY);
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/calculator');
  await expect(page.locator('.user-chip')).toBeVisible();

  let release = await hold('**/api/auth/session');
  await page.reload();
  await settled(page);
  const table = await top('.stage-wrap');
  release();
  await expect(page.locator('.user-chip')).toBeVisible();
  expect.soft(await top('.stage-wrap'), 'calculator table').toBe(table);

  await page.unrouteAll();
  await page.setViewportSize({ width: 390, height: 740 });
  // the plan kept for the next visit knows the number of hands, so start without it
  await page.evaluate(() => localStorage.removeItem('pokerlab_plan_v2'));
  release = await hold(/\/api\/(searches|billing\/status)/);
  await page.goto('/library');
  await expect(page.getByText('Loading hand history…')).toBeVisible();
  const search = await top('.library-search');
  release();
  await expect(page.locator('.hist-row').first()).toBeVisible();
  expect.soft(await top('.library-search'), 'library search').toBe(search);
});

test('pot odds stay inside the results card on small tablets', async ({ page }) => {
  await page.setViewportSize({ width: 744, height: 1133 });
  await page.goto('/calculator');
  await settled(page);
  await page.getByRole('button', { name: 'Try sample hand' }).click();
  await expect(page.locator('.results-table tbody tr')).toHaveCount(2);
  const fits = () => page.evaluate(() => {
    const right = selector => document.querySelector(selector).getBoundingClientRect().right;
    return { panel: right('.pot-odds') < right('.results'), page: document.documentElement.scrollWidth <= window.innerWidth };
  });
  for (const width of [721, 744, 768, 820, 821, 900]) {
    await page.setViewportSize({ width, height: 1133 });
    await expect.poll(fits, { message: 'sample hand at ' + width, timeout: 2000 }).toEqual({ panel: true, page: true });
  }
  // The longest name a seat accepts, without a place to wrap.
  await page.getByRole('button', { name: 'Player 1', exact: true }).click();
  await page.locator('.seat-name-input').fill('W'.repeat(18));
  await page.keyboard.press('Enter');
  for (const width of [721, 768, 821, 900]) {
    await page.setViewportSize({ width, height: 1133 });
    await expect.poll(fits, { message: 'long name at ' + width, timeout: 2000 }).toEqual({ panel: true, page: true });
  }
});

// WCAG contrast between the last layer, a text colour, and the backgrounds painted under it.
const contrast = (page, ...layers) => page.evaluate(list => {
  const c = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  const paint = ([selector, property]) => {
    c.fillStyle = getComputedStyle(document.querySelector(selector))[property];
    c.fillRect(0, 0, 1, 1);
    const [r, g, b] = [...c.getImageData(0, 0, 1, 1).data].map(v => (v /= 255) <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
    return .2126 * r + .7152 * g + .0722 * b + .05;
  };
  const [back, text] = list.map(paint).slice(-2);
  return Math.max(back, text) / Math.min(back, text);
}, layers);

for (const theme of ['dark', 'light']) {
  test('small text keeps its contrast in ' + theme, async ({ page }) => {
    await page.addInitScript(t => localStorage.setItem('holdem_theme_v1', t), theme);
    const readable = async (...layers) => expect.soft(await contrast(page, ...layers), layers.at(-1)[0]).toBeGreaterThanOrEqual(4.5);
    await page.goto('/replayer');
    await settled(page);
    const builder = ['.bt-felt', 'backgroundColor'], pill = ['.bt-pot', 'backgroundColor'];
    await readable(builder, pill, ['.bt-pot b', 'color']);
    await readable(builder, pill, ['.bt-pot span', 'color']);
    await readable(builder, ['.bt-street', 'color']);
    await page.getByRole('button', { name: 'Try sample hand' }).click();
    const felt = ['.replay-table .felt', 'backgroundColor'];
    await readable(felt, ['.replay-pot', 'backgroundColor'], ['.replay-pot-val', 'color']);
    await readable(felt, ['.replay-street-tag', 'color']);

    await page.goto('/calculator');
    await expect(page.locator('.pot-odds-empty .pot-result')).toHaveCSS('opacity', '1');
    await readable(['.results', 'backgroundColor'], ['.pot-result-row .lbl', 'color']);
    await readable(['.results', 'backgroundColor'], ['.pot-result-row .val', 'color']);

    await page.goto('/analytics/performance');
    const seats = page.locator('.ci-seats button');
    await expect(seats.nth(1)).toBeVisible();
    for (let n = 1; n <= await seats.count(); n++) {
      const seat = '.ci-seats button:nth-child(' + n + ')';
      await readable(['.ci-starting', 'backgroundColor'], [seat, 'backgroundColor'], [seat + ' small', 'color']);
    }
  });
}

test('a seat name on a phone can be tapped without hitting the cards', async ({ browser }) => {
  const page = await browser.newPage({ viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true });
  await page.goto('/calculator');
  await settled(page);
  await page.getByRole('button', { name: 'Try sample hand' }).click();
  for (const name of await page.locator('.seat-name-btn').all()) {
    const height = await name.evaluate(el => {
      const { x, y, width, height } = el.getBoundingClientRect();
      const inside = at => document.elementFromPoint(x + width / 2, at)?.closest('button') === el;
      let top = y + height / 2, bottom = top;
      while (inside(top - 1)) top--;
      while (inside(bottom + 1)) bottom++;
      return bottom - top;
    });
    expect.soft(height).toBeGreaterThanOrEqual(23);
  }
  const remove = page.getByRole('button', { name: 'Remove' }).first();
  await remove.tap();
  await expect(page.getByRole('button', { name: 'Remove' })).toHaveCount(1);
  await page.close();
});

test('a long account name leaves the close button of the phone history drawer on screen', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.route('**/api/auth/session', route => route.fulfill({ json: {
    user: { id: 'local-pro', email: 'local@pokerlab.test', name: 'Maximiliano Alejandro Fernandez-Gonzalez', isFixture: true },
  } }));
  await page.goto('/calculator');
  await settled(page);
  await page.locator('.user-chip').click();
  await page.getByRole('button', { name: 'Hand history', exact: true }).click();
  const drawer = page.getByRole('dialog', { name: 'Hand history' });
  await expect(drawer.getByText(/Maximiliano/)).toBeVisible();
  await drawer.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)));
  const close = await drawer.getByRole('button', { name: 'Close' }).boundingBox();
  expect(close.x + close.width).toBeLessThanOrEqual(360);
});

test('names and dates in the phone history drawer stay clear of the star', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.route(/\/api\/searches\?/, async route => {
    const data = await (await route.fetch()).json();
    data.searches[0].name = 'River bluff against the tight regular on a paired board';
    await route.fulfill({ json: data });
  });
  await page.goto('/calculator');
  await settled(page);
  await page.locator('.user-chip').click();
  await page.getByRole('button', { name: 'Hand history', exact: true }).click();
  const rows = page.locator('.drawer .hist-row');
  await expect(rows.first()).toContainText('River bluff');
  const covered = await rows.evaluateAll(all => all.filter(row => {
    const edge = row.querySelector('.hist-actions').getBoundingClientRect().left;
    return [...row.querySelectorAll('.hist-row-stage, .hist-time')].some(e => e.getBoundingClientRect().right > edge);
  }).map(row => row.innerText));
  expect(covered).toEqual([]);
});

test('a large result stays on one line in its tile', async ({ page }) => {
  await page.route('**/api/stats/hands*', route => route.fulfill({ json: { hands: [{
    id: 'big', name: 'Hand #1', createdAt: '2026-09-01T10:00:00Z', playedAt: '2026-09-01T10:00:00Z',
    session: { id: 's1', label: 'friday', playedAt: '2026-09-01T10:00:00Z' },
    stats: { v: 3, hero: 0, pos: 'BTN', players: 6, bb: 10000, cents: true, vpip: true, pfr: true, tbOpp: false,
      tb: false, flop: false, sd: false, wsd: false, agg: 1, calls: 0, net: -123456789, pot: 246913578 },
  }] } }));
  await page.goto('/analytics');
  const value = page.locator('.st-tile', { hasText: 'Net result' }).locator('.st-tile-value');
  await expect(value).toHaveText('−$1,234,567.89');
  await page.evaluate(() => document.fonts.ready);
  const layout = () => value.evaluate(el => {
    const text = document.createRange();
    text.selectNodeContents(el);
    const tile = el.closest('.st-tile').getBoundingClientRect(), box = text.getBoundingClientRect();
    return { lines: new Set([...text.getClientRects()].map(line => line.top)).size, inside: box.right <= tile.right,
      page: document.documentElement.scrollWidth <= window.innerWidth };
  });
  for (const width of [320, 521, 1020, 1021, 1280, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    await expect.poll(layout, { message: 'at ' + width, timeout: 2000 }).toEqual({ lines: 1, inside: true, page: true });
  }
});

test('the phone menu can be used with the keyboard', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 780 });
  await page.goto('/calculator');
  await settled(page);
  const menu = page.getByRole('navigation', { name: 'Primary' }), button = page.locator('.nav-hamburger');
  await button.focus();
  await page.keyboard.press('Enter');
  await expect(menu.getByRole('button', { name: 'Calculator' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(menu.getByRole('button', { name: 'Replayer' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(button).toBeFocused();
  // Tabbing on to the page closes the menu that would cover it.
  await page.keyboard.press('Enter');
  await expect(menu).toBeVisible();
  await button.focus();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Try sample hand' })).toBeFocused();
  await expect(menu).toBeHidden();
});

test('pages open with reduced motion', async ({ page }) => {
  await page.goto('/about');
  expect(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(true);
});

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
  await expect(page.locator('.rv-file')).toContainText('2 hands');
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

test('dialogs keep the keyboard focus and give it back', async ({ page }) => {
  await page.goto('/calculator');
  await settled(page);
  await page.getByRole('button', { name: 'Try sample hand' }).click();
  const account = page.locator('.user-chip');
  const focusIn = () => page.evaluate(() => document.activeElement.closest('[role=dialog]')?.getAttribute('aria-label'));
  async function check(name, opener, open = () => page.keyboard.press('Enter')) {
    await opener.focus();
    await open();
    const dialog = page.getByRole('dialog', { name });
    await expect(dialog).toBeVisible();
    for (let i = 0; i < 20; i++) {
      await page.keyboard.press('Tab');
      expect(await focusIn()).toBe(name);
    }
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(opener).toBeFocused();
  }
  await check('Import hand history', page.getByRole('button', { name: 'Import hands' }));
  await check('Save hand', page.getByRole('button', { name: 'Favorite', exact: true }));
  await check('Hand history', account, async () => {
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name: 'Hand history', exact: true }).press('Enter');
  });
  // Creating a link removes the button that has the focus.
  const share = page.getByRole('button', { name: 'Share this hand' });
  await check('Share scenario', share, async () => {
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Share scenario' });
    await dialog.getByRole('button', { name: 'Create' }).press('Enter');
    await expect(dialog.getByLabel('Short link')).toBeVisible();
  });
});

for (const [count, twice] of [[4, false], [3, true], [4, true], [6, true]]) {
  test(`seats leave the board readable on a phone, ${count} players${twice ? ', run twice' : ''}`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const card = id => ({ v: id[0], s: id[1] });
    const seats = ['AsAh', 'KsKh', 'QsQh', 'JsJh', 'TsTh', '9s9h'].slice(0, count)
      .map((hole, i) => ({ name: 'Guest ' + i, stack: 10000, cards: hole.match(/../g).map(card) }));
    const order = seats.map((_, i) => (i + 3) % count);
    // the first, uncompressed link format; everybody is all-in before the flop
    const hand = {
      s: { sb: 50, bb: 100, ante: 0, cents: true, seats },
      a: order.map((seat, i) => ({ seat, type: i ? 'call' : 'raise', amount: 10000, street: 0 })),
      b: ['2c', '3d', '4c', '6d', '7c'].map(card), w: { 0: 10000 * count },
      ...(twice && { b2: ['8c', '8d', '7d', '5c', '4d'].map(card),
        rr: [1, 2].map(run => ({ run, won: { [run - 1]: 5000 * count } })) }),
    };
    await page.goto('/#r=' + Buffer.from(JSON.stringify(hand)).toString('base64url'));
    await page.getByRole('button', { name: 'Last' }).click();
    await expect(page.locator('.replay-table.compact .replay-board > div:not([class])')).toHaveCount(twice ? 10 : 5);
    const covered = await page.evaluate(() => {
      const boxes = selector => [...document.querySelectorAll(selector)].map(e => e.getBoundingClientRect());
      const seats = boxes('.replay-seat-plate, .replay-seat-cards > *');
      return Math.max(...boxes('.replay-board > div:not([class])').flatMap(c => seats.map(s =>
        Math.max(0, Math.min(c.right, s.right) - Math.max(c.left, s.left)) *
        Math.max(0, Math.min(c.bottom, s.bottom) - Math.max(c.top, s.top)) / (c.width * c.height))));
    });
    expect(covered).toBeLessThan(.15);
  });
}

for (const count of [7, 8, 9, 10]) {
  test(count + '-handed replays stay readable on a phone', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    const seats = Array.from({ length: count }, (_, i) => ({ name: 'Guest ' + i, stack: 123456, pos: 'UTG1', cards: null }));
    // the first, uncompressed link format
    const hand = { s: { sb: 50, bb: 100, ante: 0, cents: true, seats }, a: [], b: [] };
    await page.goto('/#r=' + Buffer.from(JSON.stringify(hand)).toString('base64url'));
    await expect(page.locator('.replay-table.compact .replay-seat')).toHaveCount(count);
    const { size, overlaps } = await page.evaluate(() => {
      const scale = new DOMMatrix(getComputedStyle(document.querySelector('.replay-stage-inner')).transform).a;
      const all = selector => [...document.querySelectorAll(selector)];
      const boxes = all('.replay-seat-plate, .replay-board').map(e => e.getBoundingClientRect());
      return {
        size: Math.min(...all('.replay-seat-name, .replay-stack-num, .replay-bet').map(e => parseFloat(getComputedStyle(e).fontSize) * scale)),
        overlaps: boxes.flatMap((a, i) => boxes.slice(i + 1).filter(b =>
          Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1)).length,
      };
    });
    expect(size).toBeGreaterThan(8.5);
    expect(overlaps).toBe(0);
  });
}

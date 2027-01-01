import { randomUUID } from 'node:crypto';
import { test, expect } from '@playwright/test';

async function signIn(request) {
  const username = 'qa-' + randomUUID().slice(0, 12);
  const credentials = { username, password: randomUUID() };
  const signup = await request.post('/api/auth/signup', { data: credentials });
  expect(signup.ok()).toBe(true);
  const { csrfToken } = await (await request.get('/api/auth/csrf')).json();
  const login = await request.post('/api/auth/callback/credentials', {
    form: { ...credentials, csrfToken }, headers: { 'X-Auth-Return-Redirect': '1' },
  });
  expect(login.ok()).toBe(true);
  const session = await (await request.get('/api/auth/session')).json();
  expect(session.user.email).toBe(username);
}

// 119 raises win $1 each, 118 folds lose 50 cents each. One player is
// dealt into another 160 hands without us. The last 16 payouts are invalid.
function sessionFiles() {
  const hands = Array.from({ length: 413 }, (_, i) => {
    const win = i < 119;
    const id = i < 237 ? 'owner' : 'other';
    return {
      number: i + 1, id: 'deal-' + i, gameType: 'th', dealerSeat: 0,
      smallBlind: 50, bigBlind: 100, startedAt: '2026-04-15T08:10:00Z',
      players: [
        { seat: 0, id, name: id === 'owner' ? 'Alex' : 'Jo', hand: win || i < 141 ? ['Ah','Ad'] : ['7c','2d'], stack: 10000 },
        { seat: 1, id: 'bb', name: 'Chris', stack: 10000 },
      ],
      events: (win ? [{ type: 8, seat: 0, value: 250 }, { type: 11, seat: 1 }, { type: 10, seat: 0, value: 200 }] :
        [{ type: 11, seat: 0 }, { type: 10, seat: 1, value: i < 397 ? 100 : 800 }]).map(payload => ({ payload })),
    };
  });
  const ledger = 'player_nickname,player_id,session_start_at,session_end_at,buy_in,buy_out,stack,net\n' +
    'Alex,owner,2026-04-15T08:00:00Z,2026-04-15T10:00:00Z,10000,16000,0,6000\n' +
    'Chris,bb,2026-04-15T08:00:00Z,2026-04-15T10:00:00Z,10000,4000,0,-6000';
  return [
    { name: 'poker_now_log_pglQA.json', mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ gameId: 'pglQA', playerId: 'owner', hands })) },
    { name: 'poker_now_ledger_pglQA.csv', mimeType: 'text/csv', buffer: Buffer.from(ledger) },
  ];
}

test('real account saves one full report, extends the replay selection, archives and deletes', async ({ page, browser, baseURL }) => {
  const button = name => page.getByRole('button', { name, exact: typeof name === 'string' });
  const get = async url => (await page.request.get('/api/' + url)).json();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await signIn(page.request);
  async function save(retention) {
    await page.goto('/analytics/bankroll');
    await button('Import ledger').first().click();
    const dialog = page.getByRole('dialog', { name: 'Import hand history' });
    await dialog.locator('input[type=file]').first().setInputFiles(sessionFiles());
    await dialog.getByRole('button', { name: /Alex/ }).click();
    await expect(page.getByText('The ledger matches the result from these hands.')).toBeVisible();
    await expect(page.getByText('+$30.00', { exact: true })).toBeVisible();
    await button('Save session').click();
    const modal = page.getByRole('dialog', { name: 'Save session' });
    await modal.getByLabel('Session name').fill('Wednesday');
    await modal.getByLabel(retention).check();
    await modal.getByRole('button', { name: 'Save session' }).click();
    await expect(page.getByText(/Session saved · 237 hands in report/)).toBeVisible();
    await button('View saved report').click();
    await page.reload();
    await expect(page.getByText('+$60.00', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('119 of 237', { exact: true })).toBeVisible();
    return page.getByRole('region', { name: 'Session score' }).locator('strong').first().innerText();
  }

  const score = await save(/Statistics only/);
  expect(score).toMatch(/\d+ \/ 100/);
  await expect(page.getByText('0 of 237 hands available to replay')).toBeVisible();
  expect(await save(/Key hands/)).toBe(score);
  await expect(page.getByText('5 of 237 hands available to replay')).toBeVisible();
  expect(await save(/All my hands/)).toBe(score);
  const { sessions } = await get('sessions?list=1');
  expect(sessions).toHaveLength(1);
  expect(sessions[0]).toMatchObject({ label: 'Wednesday', hands: 237, replays: 237, observations: 397, ledger: true, complete: true });
  expect((await get('bankroll')).records).toHaveLength(1);
  const second = await browser.newContext({ baseURL });
  try {
    await signIn(second.request);
    expect((await (await second.request.get('/api/sessions?list=1')).json()).sessions).toEqual([]);
  } finally { await second.close(); }
  await page.goto('/library');
  await button('Sessions').click();
  await button('Archive replays for Wednesday').click();
  await button('Archive 237 replays').click();
  await expect(page.getByText('Replays archived.')).toBeVisible();
  await button('Review').last().click();
  await expect(page.getByText('0 of 237 hands available to replay')).toBeVisible();
  await expect(page.getByText('119 of 237', { exact: true })).toBeVisible();
  await expect(page.getByText('+$30.00', { exact: true })).toBeVisible();
  await page.goto('/library');
  await button('Sessions').click();
  await button('Delete Wednesday').click();
  await expect(button('Delete session')).toBeDisabled();
  await page.getByRole('textbox', { name: /Type DELETE/ }).fill('DELETE');
  await button('Delete session').click();
  await expect(page.getByText('Session deleted.')).toBeVisible();
  expect((await get('sessions?list=1')).sessions).toEqual([]);
  expect((await get('bankroll')).records).toEqual([]);
  expect(errors).toEqual([]);
});

test('a game saved in euros stays in euros when its log is imported again without the ledger', async ({ page }) => {
  const button = name => page.getByRole('button', { name, exact: true });
  const dialog = page.getByRole('dialog');
  await signIn(page.request);
  async function save(files, retention, unit) {
    await page.goto('/analytics/bankroll');
    await button('Import hands').click();
    await dialog.locator('input[type=file]').first().setInputFiles(files);
    if (unit) {
      await dialog.getByRole('combobox', { name: 'Unit' }).click();
      await page.getByRole('option', { name: unit }).click();
    }
    await dialog.getByRole('button', { name: /Alex/ }).click();
    await button('Save session').click();
    await dialog.getByLabel(retention).check();
    await expect(dialog.getByText('its hands are saved in €')).toHaveCount(unit ? 0 : 1);
    await dialog.getByRole('button', { name: 'Save session' }).click();
    await expect(page.getByText(/Session saved · 237 hands in report/)).toBeVisible();
    await expect(page.getByText('+€60.00', { exact: true }).first()).toBeVisible();
  }
  const [log, ledger] = sessionFiles();
  await save([log, ledger], /Key hands/, 'EUR (€)');
  await save([log], /All my hands/);
  const get = async path => (await page.request.get('/api/' + path)).json();
  const { items } = await get('sessions');
  const { hands } = await get('stats/review?limit=500');
  const table = (await get('observations')).hands;
  expect([items, hands, table].map(rows => rows.length)).toEqual([237, 237, 397]);
  expect(new Set([...items.map(row => row.stats.currency), ...hands.map(h => h.replay.setup.currency), ...table.map(h => h.unit),
    ...(await get('bankroll')).records.map(r => r.unit)])).toEqual(new Set(['€']));
  await button('View saved report').click();
  await expect(page.getByText('237 of 237 hands available to replay')).toBeVisible();
  await expect(page.getByText('The ledger matches the result from these hands.')).toBeVisible();
  await expect(page.getByRole('main')).not.toContainText('$');
});

test('unlink and identity reset keep a saved session until a confirmed data reset clears it across tabs', async ({ page, context }) => {
  const get = async path => (await page.request.get('/api/' + path)).json();
  const button = name => page.getByRole('button', { name, exact: true });
  const modal = page.getByRole('dialog');
  const confirm = async (label, phrase) => {
    await button(label).click();
    const submit = modal.getByRole('button', { name: label });
    await expect(submit).toBeDisabled();
    await modal.getByRole('textbox').fill(phrase);
    await submit.click();
    await expect(modal).toHaveCount(0);
  };
  await signIn(page.request);
  const { user } = await get('auth/session');
  await page.goto('/analytics/bankroll');
  await button('Import ledger').first().click();
  await modal.locator('input[type=file]').first().setInputFiles(sessionFiles());
  await modal.getByRole('button', { name: /Alex/ }).click();
  await button('Save session').click();
  await modal.getByLabel(/All my hands/).check();
  await modal.getByRole('button', { name: 'Save session' }).click();
  await expect(page.getByText(/Session saved · 237 hands in report/)).toBeVisible();
  const ledger = await get('bankroll');
  expect(ledger.records).toHaveLength(1);
  const guest = { ref:'a'.repeat(64), aliases:['Guest'], isSelf:true };
  const linked = await page.request.post('/api/players', { data: { op:'identify', players:[guest] } });
  expect(linked.ok()).toBe(true);

  await page.setViewportSize({ width:375, height:780 });
  await page.goto('/account');
  await page.getByText('Data & Privacy').click();
  await expect(page.locator('.privacy-ids li')).toHaveCount(2);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  await button('Unlink ID …aaaaaa').click();
  await page.keyboard.press('Escape');
  await expect(modal).toHaveCount(0);
  await button('Unlink ID …aaaaaa').click();
  await modal.getByRole('button', { name:'Unlink ID' }).click();
  await expect(page.locator('.privacy-ids li')).toHaveCount(1);
  await confirm('Reset player identity', 'RESET IDENTITY');
  await expect(page.getByText(/No PokerNow IDs/)).toBeVisible();
  const { profiles } = await get('players');
  expect(profiles.some(p => p.isSelf)).toBe(false);
  expect(profiles.some(p => p.name === 'Chris')).toBe(true);
  expect((await get('sessions?list=1')).sessions).toMatchObject([{ hands:237, replays:237, ledger:true }]);
  expect(await get('bankroll')).toEqual(ledger);

  const second = await context.newPage();
  await second.goto('/analytics/opponents');
  await expect(second.getByText('Manage players')).toBeVisible();
  await confirm('Reset all poker data', 'RESET ALL DATA');
  await expect(page.getByText(/All poker data reset/)).toBeVisible();
  await expect(second.getByRole('heading', { name:'Account settings' })).toBeVisible();
  await expect(second.getByText(/0 of 500 hands saved/)).toBeVisible();
  await second.close();
  await page.reload();
  await expect(page.getByText(/0 of 500 hands saved/)).toBeVisible();
  expect((await get('auth/session')).user.id).toBe(user.id);
  expect((await get('sessions?list=1')).sessions).toEqual([]);
  expect((await get('bankroll')).records).toEqual([]);
  expect((await get('players')).profiles).toEqual([]);
  expect((await get('observations')).hands).toEqual([]);
});

test('an interrupted extension leaves the earlier report intact until the whole log is accepted', async ({ page }) => {
  const button = name => page.getByRole('button', { name, exact: true });
  const reports = async () => (await (await page.request.get('/api/sessions?list=1')).json()).sessions;
  await signIn(page.request);
  async function importLog(count) {
    const [file] = sessionFiles();
    const log = JSON.parse(file.buffer.toString());
    const template = log.hands[0];
    log.hands = Array.from({ length: count }, (_, i) => ({ ...template, number: i + 1, id: 'deal-' + i }));
    await page.goto('/analytics/bankroll');
    await button('Import ledger').first().click();
    const dialog = page.getByRole('dialog', { name: 'Import hand history' });
    await dialog.locator('input[type=file]').first().setInputFiles({ ...file, buffer: Buffer.from(JSON.stringify(log)) });
    await dialog.getByRole('button', { name: /Alex/ }).click();
    await button('Save session').click();
    const modal = page.getByRole('dialog', { name: 'Save session' });
    await modal.getByLabel(/Statistics only/).check();
    await modal.getByRole('button', { name: 'Save session' }).click();
  }
  await importLog(100);
  await expect(page.getByText(/Session saved · 100 hands in report/)).toBeVisible();
  let fail = true, throttle = true;
  const parts = [];
  await page.route('**/api/sessions', async route => {
    const request = route.request();
    const body = request.method() === 'POST' && request.postDataJSON();
    if (body.op === 'save') {
      if (throttle) {
        throttle = false;
        await route.fulfill({ status: 429, headers: { 'Retry-After': '2' }, json: { error: 'Try again' } });
        return;
      }
      parts.push([body.uploadId, body.offset]);
      if (fail && body.final) {
        fail = false;
        await route.fulfill({ status: 503, json: { error: 'Interrupted' } });
        return;
      }
    }
    await route.continue();
  });
  await importLog(750);
  await expect(page.getByText(/Saving resumes automatically/)).toBeVisible();
  await expect(page.getByText(/Session report incomplete. Interrupted/)).toBeVisible();
  expect(await reports()).toMatchObject([{ hands: 100, complete: true, replays: 0 }]);
  await button('Retry save').click();
  await expect(page.getByText(/Session saved · 750 hands in report/)).toBeVisible();
  expect(parts.map(([, offset]) => offset)).toEqual([0, 500, 0, 500]);
  expect(new Set(parts.map(([key]) => key)).size).toBe(1);
  expect(await reports()).toMatchObject([{ hands: 750, complete: true, replays: 0, observations: 750 }]);
  await button('View saved report').click();
  await expect(page.getByText('750 of 750', { exact: true })).toBeVisible();
});

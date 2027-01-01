import { test, expect } from '@playwright/test';

// This file only reads the Local Pro account. Hand, player and game IDs
// are separate from the fixtures that exercise permanent session saves.
function history(key) {
  const playerId = key + '-owner';
  const events = [
    { type: 7, seat: 0, value: 100 }, { type: 0, seat: 1 },
    ...[['Th', 'Ts', '2c'], ['4d'], ['Qd']].flatMap((cards, i) => [
      { type: 9, turn: i + 1, cards }, { type: 0, seat: 1 }, { type: 0, seat: 0 },
    ]),
    { type: 10, seat: 0, value: 200 },
  ].map(payload => ({ payload }));
  return {
    playerId, gameId: key + '-table',
    hands: Array.from({ length: 61 }, (_, i) => ({
      id: key + '-deal-' + i, number: i + 1, gameType: 'th', smallBlind: 50, bigBlind: 100,
      dealerSeat: 0, startedAt: '2026-03-28T18:00:00Z', events,
      players: [
        { seat: 0, id: playerId, name: 'Ember', stack: 10000, hand: ['Ad', 'Td'] },
        { seat: 1, id: key + '-seat', name: 'Ocean', stack: 10000 },
      ],
    })),
  };
}

for (const touch of [true, false]) {
  const device = touch ? 'phone' : 'desktop';
  test.describe('Replay selection on ' + device, () => {
    test.use({ hasTouch: touch, isMobile: touch,
      viewport: touch ? { width: 375, height: 780 } : { width: 1280, height: 900 } });

    test('previews across a page boundary and returns to the same row without saving', async ({ page }) => {
      const click = el => touch ? el.tap() : el.click();
      const writes = [];
      page.on('request', req => {
        if (req.method() !== 'POST') return;
        const path = new URL(req.url()).pathname;
        if (path === '/api/sessions' && req.postDataJSON()?.op === 'check') return;
        if (['/api/sessions', '/api/searches/import', '/api/players', '/api/observations'].includes(path)) writes.push(path);
      });
      if (touch) await page.addInitScript(() => localStorage.setItem('holdem_theme_v1', 'light'));
      await page.goto('/analytics/bankroll');
      await click(page.getByRole('button', { name: 'Import ledger', exact: true }).first());
      const upload = page.getByRole('dialog', { name: 'Import hand history' });
      await upload.locator('input[type=file]').first().setInputFiles({
        name: 'preview.json', mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify(history('preview-' + device))),
      });
      await click(upload.getByRole('button', { name: /Ember.*61 hands/ }));
      await click(page.getByRole('button', { name: 'Save session', exact: true }));
      const save = page.getByRole('dialog', { name: 'Save session' });
      await click(save.getByRole('button', { name: /Choose hands/ }));
      const picker = page.getByRole('dialog', { name: 'Choose replays' });
      const eye = picker.getByRole('button', { name: 'Preview hand #60' });
      await eye.scrollIntoViewIfNeeded();
      const scroll = () => picker.locator('.upload-hands-scroll').evaluate(el => el.scrollTop);
      const before = await scroll();
      expect(before).toBeGreaterThan(0);
      const row = picker.locator('.upload-hand-wrap').filter({ has: page.getByLabel('Preview hand #60') });
      const board = await row.getByRole('img', { name: /^Board/ }).boundingBox();
      const eyeBox = await eye.boundingBox();
      expect(eyeBox.width).toBeGreaterThanOrEqual(44);
      expect(board.x + board.width).toBeLessThan(eyeBox.x);
      if (touch) await eye.tap();
      else await eye.press('Enter');
      const preview = page.getByRole('dialog', { name: 'Hand #60' });
      await expect(preview.getByRole('button', { name: 'Select hand' })).toHaveAttribute('aria-pressed', 'false');
      await expect(preview.getByText('+$1.00')).toBeVisible();
      if (touch) await preview.getByLabel('Next hand').tap();
      else await page.keyboard.press('ArrowRight');
      const next = page.getByRole('dialog', { name: 'Hand #61' });
      await expect(next.getByLabel('Next hand')).toBeDisabled();
      await click(next.getByRole('button', { name: 'Select hand' }));
      if (touch) await next.getByRole('button', { name: 'Back to list' }).tap();
      else await page.keyboard.press('Escape');
      await expect(eye).toBeFocused();
      expect(await scroll()).toBe(before);
      await expect(picker.getByLabel('Remove hand 61')).toBeVisible();
      await click(picker.getByRole('button', { name: 'Add 1 replay' }));
      await expect(save.getByText(/Your report covers all 61 hands/)).toBeVisible();
      await click(save.getByRole('button', { name: 'Cancel' }));
      await expect(save).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Save session', exact: true })).toBeFocused();
      expect(writes).toEqual([]);
    });
  });
}

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Account, ExportHands } from './Account.jsx';

const response = (data, ok = true) => ({ ok, json: async () => data });
const code = 'A_b-9' + 'x'.repeat(38);

beforeEach(() => vi.stubGlobal('fetch', vi.fn()));
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function openRecovery() {
  render(<Account user={{ name: 'Alex', email: 'alex' }} plan={{ plan: 'free' }} />);
  const summary = screen.getByText('Password recovery');
  fireEvent.click(summary);
  return summary;
}

function generate(password) {
  fireEvent.change(screen.getByLabelText('Current password'), { target: { value: password } });
  fireEvent.click(screen.getByRole('button', { name: 'Generate recovery code' }));
}

describe('Account recovery codes', () => {
  it.each([
    ['Google', { email: 'alex@example.com' }],
    ['local fixture', { email: 'alex', isFixture: true }],
  ])('omits password recovery for a %s account', (_, user) => {
    render(<Account user={user} plan={{ plan: 'pro' }} />);
    expect(screen.queryByText('Password recovery')).toBeNull();
  });

  it('clears the current password even on failure, allows retry, then removes the saved code', async () => {
    fetch.mockResolvedValueOnce(response({ error: 'Check your current password.' }, false))
      .mockResolvedValueOnce(response({ code }));
    openRecovery();
    generate('incorrect');
    expect(screen.getByLabelText('Current password')).toHaveValue('');
    expect(await screen.findByRole('alert')).toHaveTextContent('Check your current password.');
    generate(' correct password ');
    const [url, options] = fetch.mock.lastCall;
    expect(url).toBe('/api/recovery');
    expect(options).toMatchObject({ method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' } });
    expect(JSON.parse(options.body)).toEqual({ action: 'issue', password: ' correct password ' });
    expect(await screen.findByText(code)).toBeVisible();
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'I saved my code' }));
    expect(screen.queryByText(code)).toBeNull();
    expect(screen.getByLabelText('Current password')).toHaveValue('');
  });

  it('forgets a generated code when the panel is closed', async () => {
    fetch.mockResolvedValue(response({ code }));
    const summary = openRecovery();
    generate('test password');
    expect(await screen.findByText(code)).toBeVisible();
    fireEvent.click(summary);
    await waitFor(() => expect(screen.queryByText(code)).toBeNull());
    fireEvent.click(summary);
    expect(screen.getByLabelText('Current password')).toHaveValue('');
  });

  it('discards a code that arrives after the panel was closed', async () => {
    let finish;
    fetch.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    const summary = openRecovery();
    generate('test password');
    expect(screen.getByRole('button', { name: 'Generate recovery code' })).toBeDisabled();
    // The native toggle event runs asynchronously. Finish the request only after it fires.
    const closed = new Promise(resolve => summary.closest('details').addEventListener('toggle', resolve, { once: true }));
    fireEvent.click(summary);
    await act(async () => {
      await closed;
      finish(response({ code }));
    });
    fireEvent.click(summary);
    expect(screen.queryByText(code)).toBeNull();
  });
});

describe('Hand history export', () => {
  beforeEach(() => {
    vi.stubGlobal('URL', class extends URL {
      static createObjectURL = vi.fn(() => 'blob:account-hands');
      static revokeObjectURL = vi.fn();
    });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  });

  it('downloads one JSON file with every page in order, then releases the URL', async () => {
    const one = { id: 'a', name: 'First', replay: { hero: ['Ac', '8h'] } };
    const two = { id: 'b', name: 'Second' };
    fetch.mockResolvedValueOnce(response({ hands: [one], nextCursor: 'a/b+c' }))
      .mockResolvedValueOnce(response({ hands: [two], nextCursor: null }));
    render(<ExportHands />);
    vi.useFakeTimers();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Export hands' }));
    });
    const opts = expect.objectContaining({ credentials: 'include', cache: 'no-store' });
    expect(fetch).toHaveBeenNthCalledWith(1, '/api/export', opts);
    expect(fetch).toHaveBeenNthCalledWith(2, '/api/export?cursor=a%2Fb%2Bc', opts);
    const click = HTMLAnchorElement.prototype.click;
    expect(click).toHaveBeenCalledTimes(1);
    expect(click.mock.contexts[0]).toMatchObject({ download: 'pokerlab-hands.json', href: 'blob:account-hands' });
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
    vi.runAllTimers();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:account-hands');
    vi.useRealTimers();
    const [[blob]] = URL.createObjectURL.mock.calls;
    expect(blob.type).toBe('application/json');
    const json = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsText(blob);
    });
    expect(JSON.parse(json)).toEqual({ hands: [one, two] });
  });

  it('includes every statistics page even with no saved replays', async () => {
    const reports = [{ name: 'First' }, { name: 'Second' }];
    fetch.mockResolvedValueOnce(response({ hands: [], sessionHistory: true }))
      .mockResolvedValueOnce(response({ items: reports.slice(0, 1), nextCursor: 'site:1' }))
      .mockResolvedValueOnce(response({ items: reports.slice(1) }));
    render(<ExportHands />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Export hands' })); });
    expect(fetch.mock.lastCall[0]).toBe('/api/export?reports=1&cursor=site%3A1');
    const reader = new FileReader();
    const json = await new Promise((resolve, reject) => {
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsText(URL.createObjectURL.mock.calls[0][0]);
    });
    expect(JSON.parse(json)).toEqual({ hands: [], reports });
  });

  it('prevents a stalled export from downloading a partial history', async () => {
    fetch.mockResolvedValue(response({ hands: [{ id: 'a' }], nextCursor: 'a' }));
    render(<ExportHands />);
    fireEvent.click(screen.getByRole('button', { name: 'Export hands' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Export failed');
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });

  it('never downloads a partial export and restarts from page one on retry', async () => {
    fetch.mockResolvedValueOnce(response({ hands: [{ id: 'a' }], nextCursor: 'a' }))
      .mockResolvedValueOnce(response({}, false))
      .mockResolvedValueOnce(response({ hands: [], nextCursor: null }));
    render(<ExportHands />);
    const button = screen.getByRole('button', { name: 'Export hands' });
    fireEvent.click(button);
    expect(button).toBeDisabled();
    expect(await screen.findByRole('alert')).toHaveTextContent('Export failed');
    expect(URL.createObjectURL).not.toHaveBeenCalled();
    expect(HTMLAnchorElement.prototype.click).not.toHaveBeenCalled();
    expect(button).toBeEnabled();
    vi.useFakeTimers();
    await act(async () => { fireEvent.click(button); });
    expect(fetch.mock.lastCall[0]).toBe('/api/export');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(HTMLAnchorElement.prototype.click).toHaveBeenCalledTimes(1);
    vi.runAllTimers();
  });
});

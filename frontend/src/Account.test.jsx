import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Account, ExportHands } from './Account.jsx';
import { resetAccountData } from './api.js';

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

it.each([
  ['month', '2027-01-20T12:00:00.000Z', 'Monthly subscription'],
  ['year', '2027-01-20T12:00:00.000Z', 'Annual subscription'],
  [null, '2027-01-20T12:00:00.000Z', 'Pro until Jan 20, 2027. It won’t renew.'],
  [null, null, 'Pro without a subscription'],
])('describes Pro with interval %s ending %s', (interval, expiresAt, text) => {
  render(<Account user={{ email: 'alex@example.com' }} plan={{ plan: 'pro', interval, expiresAt }}/>);
  expect(screen.getByText(text)).toBeInTheDocument();
});

it('shows the username once when there is no display name', () => {
  render(<Account user={{ name: 'casey', email: 'casey' }} plan={{ plan: 'free' }} />);
  expect(screen.getByText('casey')).toBeInTheDocument();
});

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

  it('discards a code that arrives after the panel was closed and says that it was made', async () => {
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
    expect(screen.getByRole('alert')).toHaveTextContent('any earlier code may no longer work');
  });

  it.each([
    ['the connection fails', () => { throw new TypeError('Failed to fetch'); }],
    ['an error page comes back', () => ({ ok: false, status: 504, json: async () => JSON.parse('An error occurred') })],
  ])('warns that the earlier code may be gone when %s', async (_, answer) => {
    fetch.mockImplementation(async () => answer());
    openRecovery();
    generate('test password');
    expect(await screen.findByRole('alert')).toHaveTextContent('Your new code could not be shown, and any earlier code may no longer work. Please generate another one.');
  });
});

describe('Billing', () => {
  it.each([
    ['pro', true, ['Manage subscription']],
    ['free', true, ['Compare plans', 'Manage subscription']],
    ['free', false, ['Compare plans']],
  ])('%s with customer %s', (plan, hasCustomer, actions) => {
    const manage = vi.fn();
    render(<Account user={{ email: 'alex@example.com' }} plan={{ plan, hasCustomer }} manage={manage}/>);
    expect(screen.queryAllByText(/^(Compare plans|Manage subscription)$/).map(el => el.textContent)).toEqual(actions);
    if (hasCustomer) fireEvent.click(screen.getByRole('button', { name: 'Manage subscription' }));
    expect(manage).toHaveBeenCalledTimes(hasCustomer ? 1 : 0);
  });

  it('keeps Stripe out of the local Pro account', () => {
    render(<Account user={{ email: 'alex', isFixture: true }} plan={{ plan: 'free', hasCustomer: true }}/>);
    expect(screen.queryByText('Manage subscription')).toBeNull();
  });
});

describe('Data & Privacy', () => {
  const refs = [{ ref: 'a'.repeat(64), aliases: ['Ace', 'Al'] }, { ref: 'b'.repeat(64), aliases: ['Guest'] }];
  const self = { id: 'my-profile', name: 'Alex', isSelf: true, refs };
  const other = { id: 'other-profile', name: 'Other', refs: [] };
  const button = name => screen.getByRole('button', { name });
  const dialog = () => within(screen.getByRole('dialog'));
  function open(onReset, saving = false) {
    render(<Account user={{ id: 'me', email: 'alex' }} plan={{ plan: 'free' }} onReset={onReset} saving={saving}/>);
    expect(fetch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Data & Privacy'));
  }

  it('only shows my nicknames and confirms removing the final ID even on Free', async () => {
    const onReset = vi.fn();
    fetch.mockResolvedValueOnce(response({ profiles: [other, { ...self, refs: refs.slice(0, 1) }] }))
      .mockResolvedValueOnce(response({ profiles: [other] }));
    open(onReset);
    const unlink = await screen.findByRole('button', { name: 'Unlink ID …aaaaaa' });
    expect(screen.getByText(/Ace · Al/)).toBeVisible();
    expect(document.body).not.toHaveTextContent('Other');
    expect(document.body).not.toHaveTextContent(refs[0].ref);
    fireEvent.click(unlink);
    expect(screen.getByRole('dialog')).toHaveTextContent('last ID');
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(onReset).not.toHaveBeenCalled();
    fireEvent.click(unlink);
    fireEvent.click(dialog().getByRole('button', { name: 'Unlink ID' }));
    expect(onReset).toHaveBeenCalledWith({ op: 'unlinkSelf', profileId: self.id, ref: refs[0].ref });
    expect(await screen.findByText(/No PokerNow IDs/)).toBeVisible();
    expect(screen.queryByText('Reset player identity')).toBeNull();
    expect(button('Reset all poker data')).toBeEnabled();
  });

  it('keeps the other ID and provides clear feedback after unlinking', async () => {
    const onReset = vi.fn();
    fetch.mockResolvedValueOnce(response({ profiles: [self] }))
      .mockResolvedValueOnce(response({ profiles: [{ ...self, refs: refs.slice(0, 1) }] }));
    open(onReset);
    fireEvent.click(await screen.findByRole('button', { name: 'Unlink ID …bbbbbb' }));
    expect(screen.getByRole('dialog')).toHaveTextContent('other IDs will stay linked');
    fireEvent.click(dialog().getByRole('button', { name: 'Unlink ID' }));
    expect(onReset).toHaveBeenCalledWith({ op: 'unlinkSelf', profileId: self.id, ref: refs[1].ref });
    expect(await screen.findByText('PokerNow ID unlinked.')).toHaveFocus();
    expect(await screen.findByText(/Ace · Al/)).toBeVisible();
    expect(screen.queryByText(/Guest/)).toBeNull();
  });

  it('shows the stored state after a change whose answer was lost', async () => {
    fetch.mockResolvedValueOnce(response({ profiles: [self] })).mockResolvedValueOnce(response({ profiles: [] }));
    open(vi.fn().mockRejectedValue(new Error('Your player profile was not found. Refresh and try again.')));
    fireEvent.click(await screen.findByRole('button', { name: 'Unlink ID …aaaaaa' }));
    fireEvent.click(dialog().getByRole('button', { name: 'Unlink ID' }));
    expect(await screen.findByText(/No PokerNow IDs/)).toBeInTheDocument();
    expect(dialog().getByRole('alert')).toHaveTextContent('not found');
  });

  it.each([
    ['Reset player identity', { op: 'resetIdentity', profileId: self.id, confirmation: 'RESET IDENTITY' }],
    ['Reset all poker data', { op: 'resetData', confirmation: 'RESET ALL DATA' }],
  ])('requires the exact phrase for %s and allows a retry after an error', async (label, body) => {
    let finish;
    const onReset = vi.fn().mockRejectedValueOnce(new Error('Try later')).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    fetch.mockResolvedValueOnce(response({ profiles: [self] })).mockResolvedValueOnce(response({ profiles: [self] }))
      .mockResolvedValueOnce(response({ profiles: [] }));
    open(onReset);
    await screen.findByText(/Ace · Al/);
    fireEvent.click(button(label));
    const submit = dialog().getByRole('button', { name: label });
    const type = value => fireEvent.change(dialog().getByRole('textbox'), { target: { value } });
    expect(submit).toBeDisabled();
    type(body.confirmation.toLowerCase());
    expect(submit).toBeDisabled();
    type(body.confirmation);
    fireEvent.click(submit);
    expect(await screen.findByRole('alert')).toHaveTextContent('Try later');
    expect(screen.getByText(/Ace · Al/)).toBeInTheDocument();
    fireEvent.click(submit);
    expect(submit).toBeDisabled();
    expect(dialog().getByRole('button', { name: 'Cancel' })).toBeDisabled();
    expect(onReset).toHaveBeenCalledTimes(2);
    expect(onReset).toHaveBeenLastCalledWith(body);
    await act(async () => finish());
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByText(/No PokerNow IDs/)).toBeVisible();
  });

  it('names a reset without an answer in its own words', async () => {
    fetch.mockImplementation(async url => {
      if (url === '/api/account/data') throw new TypeError('Failed to fetch');
      return response({ profiles: [] });
    });
    open(body => resetAccountData('me', body));
    fireEvent.click(await screen.findByRole('button', { name: 'Reset all poker data' }));
    fireEvent.change(dialog().getByRole('textbox'), { target: { value: 'RESET ALL DATA' } });
    fireEvent.click(dialog().getByRole('button', { name: 'Reset all poker data' }));
    expect(await dialog().findByRole('alert')).toHaveTextContent('Could not complete this action. Try again.');
  });

  it('allows recovery from a failed lookup and blocks changes during an active save', async () => {
    fetch.mockResolvedValueOnce(response({ error: 'Offline' }, false)).mockResolvedValueOnce(response({ profiles: [self] }));
    open(vi.fn(), true);
    expect(await screen.findByRole('alert')).toHaveTextContent('Offline');
    expect(button('Reset all poker data')).toBeDisabled();
    fireEvent.click(button('Try again'));
    expect(await screen.findByRole('button', { name: 'Reset player identity' })).toBeDisabled();
    expect(button('Unlink ID …aaaaaa')).toBeDisabled();
  });

  it('keeps the data intact while a hand export is running', async () => {
    let finish;
    fetch.mockResolvedValueOnce(response({ profiles: [self] }))
      .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    open(vi.fn());
    await screen.findByText(/Ace · Al/);
    fireEvent.click(button('Export hands'));
    expect(button('Unlink ID …bbbbbb')).toBeDisabled();
    expect(button('Reset player identity')).toBeDisabled();
    expect(button('Reset all poker data')).toBeDisabled();
    await act(async () => finish(response({}, false)));
    expect(button('Reset all poker data')).toBeEnabled();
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

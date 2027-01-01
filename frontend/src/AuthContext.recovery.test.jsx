import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider, useAuth } from './AuthContext.jsx';

const response = (data, ok = true) => ({ ok, json: async () => data });
const code = 'A_b-9' + 'x'.repeat(38);
const button = name => screen.getByRole('button', { name });
const fill = (name, value) => fireEvent.change(screen.getByLabelText(name), { target: { value } });

function SignIn() {
  const { signIn, loading } = useAuth();
  return !loading && <button onClick={() => signIn()}>Open sign in</button>;
}

async function openModal() {
  const recover = vi.fn();
  vi.stubGlobal('fetch', vi.fn(async (url, options) => {
    if (url === '/api/recovery') return recover(options);
    if (url === '/api/auth/csrf') return response({ csrfToken: 'test-token' });
    if (url === '/api/auth/session') return response({ user: null });
    if (url === '/api/auth/callback/credentials') return response({ url: 'http://localhost/api/auth/signin?error=CredentialsSignin' });
    return response({});
  }));
  render(<AuthProvider><SignIn /></AuthProvider>);
  fireEvent.click(await screen.findByRole('button', { name: 'Open sign in' }));
  fill('Username', 'alex');
  fill('Password', 'forgotten');
  return recover;
}

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('Password reset from the sign-in dialog', () => {
  it('keeps the username, clears secrets, and returns to sign-in after a successful reset', async () => {
    const recover = await openModal();
    fireEvent.click(button('Sign in'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Invalid username or password');
    fireEvent.click(button('Forgot password?'));
    expect(screen.getByLabelText('Username')).toHaveValue('alex');
    expect(screen.getByLabelText('New password')).toHaveValue('');
    const password = ' my new password ';
    fill('Recovery code', code);
    fill('New password', password);
    recover.mockResolvedValue(response({ ok: true }));
    fireEvent.click(button('Reset password'));
    expect(await screen.findByRole('status')).toHaveTextContent('Password changed');
    expect(recover).toHaveBeenCalledTimes(1);
    const [options] = recover.mock.calls[0];
    expect(options).toMatchObject({ method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' } });
    expect(JSON.parse(options.body)).toEqual({ action: 'reset', username: 'alex', code, password });
    expect(screen.getByRole('dialog', { name: 'Sign in' })).toBeVisible();
    expect(screen.getByLabelText('Password')).toHaveValue('');
    expect(screen.getByLabelText('Username')).toHaveValue('alex');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(fetch.mock.calls.filter(([url]) => url === '/api/auth/callback/credentials')).toHaveLength(1);
    fireEvent.click(button('Forgot password?'));
    expect(screen.getByLabelText('Recovery code')).toHaveValue('');
  });

  it('blocks duplicate requests and closing during reset, then allows correcting an invalid code', async () => {
    const recover = await openModal();
    let finish;
    recover.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
      .mockResolvedValueOnce(response({ ok: true }));
    fireEvent.click(button('Forgot password?'));
    fill('Recovery code', 'incorrect');
    fill('New password', 'replacement');
    fireEvent.click(button('Reset password'));
    expect(button('Reset password')).toBeDisabled();
    expect(button('Close')).toBeDisabled();
    expect(button('Back to sign in')).toBeDisabled();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.getByRole('dialog', { name: 'Reset password' })).toBeVisible();
    await act(async () => finish(response({ error: 'Invalid username or recovery code.' }, false)));
    expect(screen.getByRole('alert')).toHaveTextContent('Invalid username or recovery code.');
    fill('Recovery code', code);
    fireEvent.click(button('Reset password'));
    expect(await screen.findByRole('status')).toHaveTextContent('Password changed');
    expect(recover).toHaveBeenCalledTimes(2);
  });

  it('suggests the new password when the answer to a reset is lost', async () => {
    const recover = await openModal();
    fireEvent.click(button('Forgot password?'));
    fill('Recovery code', code);
    fill('New password', 'replacement');
    recover.mockRejectedValue(new TypeError('Failed to fetch'));
    fireEvent.click(button('Reset password'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Your new password may already work, so try signing in with it first.');
  });

  it('discards a pending reset when returning to sign-in without submitting', async () => {
    const recover = await openModal();
    fireEvent.click(button('Forgot password?'));
    fill('Recovery code', code);
    fill('New password', 'replacement');
    fireEvent.click(button('Back to sign in'));
    expect(screen.getByLabelText('Password')).toHaveValue('');
    fireEvent.click(button('Forgot password?'));
    expect(screen.getByLabelText('Recovery code')).toHaveValue('');
    expect(screen.getByLabelText('New password')).toHaveValue('');
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(recover).not.toHaveBeenCalled();
  });
});

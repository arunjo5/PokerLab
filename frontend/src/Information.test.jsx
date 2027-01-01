import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { Information } from './Information.jsx';

it('says what an account stores and where IP addresses go', () => {
  render(<Information view="privacy" navigate={vi.fn()}/>);
  const text = name => screen.getByRole('heading', { name }).nextSibling.textContent;
  for (const item of ['username', 'password', 'email address', 'picture', 'cookie']) {
    expect(text('Sign-in data')).toContain(item);
  }
  expect(text('Saved hands')).toContain('Ranges and solver spots');
  expect(text('Service providers')).toContain('IP address');
});

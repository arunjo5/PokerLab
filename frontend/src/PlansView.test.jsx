import { render, screen, fireEvent, act, within } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { PlansView, FeatureList, PRO_FEATURES } from './PlansView.jsx';

const FREE = { plan: 'free', interval: null, saveCap: 500, saved: 0, hasCustomer: false, billingEnabled: true };
const PRO = { ...FREE, plan: 'pro', interval: 'year', hasCustomer: true };
const USER = { name: 'user_test01', email: 'a@b.c' };

function renderPlans(over = {}) {
  const props = {
    onExit: vi.fn(),
    onNavigate: vi.fn(),
    themeToggle: <button>theme</button>,
    userMenu: <button>menu</button>,
    user: null,
    plan: FREE,
    onGetPro: vi.fn(async () => ({ ok: true })),
    onCreateAccount: vi.fn(),
    onManage: vi.fn(async () => ({ ok: true })),
    ...over,
  };
  const utils = render(<PlansView {...props} />);
  return { ...utils, props };
}

const proCard = () => within(screen.getByRole('region', { name: 'Pro plan' }));
const freeCard = () => within(screen.getByRole('region', { name: 'Free plan' }));
const price = () => {
  const card = screen.getByRole('region', { name: 'Pro plan' });
  return {
    amount: card.querySelector('.plan-amount').textContent,
    unit: card.querySelector('.plan-unit').textContent,
    note: card.querySelector('.plan-note').textContent,
  };
};
// a deferred promise so the pending CTA state can be inspected
function deferred() {
  let settle;
  const fn = vi.fn(() => new Promise((res) => { settle = res; }));
  return { fn, resolve: async (v) => { await act(async () => { settle(v); }); } };
}

describe('PlansView billing toggle', () => {
  it('defaults to $3 a month billed at $36 a year', () => {
    renderPlans();
    expect(price()).toEqual({ amount: '$3', unit: '/ month', note: 'Billed $36 a year.' });
    expect(screen.getByRole('tab', { name: /Annual/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: 'Monthly' })).toHaveAttribute('aria-selected', 'false');
  });

  it('Monthly swaps the price and note, and Annual swaps back', () => {
    renderPlans();
    fireEvent.click(screen.getByRole('tab', { name: 'Monthly' }));
    expect(price()).toEqual({ amount: '$4', unit: '/ month', note: 'Billed month to month.' });
    expect(screen.getByRole('tab', { name: 'Monthly' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: /Annual/ })).toHaveAttribute('aria-selected', 'false');
    fireEvent.click(screen.getByRole('tab', { name: /Annual/ }));
    expect(price().amount).toBe('$3');
  });

  it('the tablist is labelled and the annual tab advertises the saving', () => {
    renderPlans();
    const list = screen.getByRole('tablist', { name: 'Billing period' });
    expect(within(list).getAllByRole('tab')).toHaveLength(2);
    expect(within(list).getByRole('tab', { name: 'Annual Save 25%' })).toBeInTheDocument();
  });

  it('moves selection and focus together with the arrow keys', () => {
    renderPlans();
    const annual = screen.getByRole('tab', { name: /Annual/ });
    const monthly = screen.getByRole('tab', { name: 'Monthly' });
    fireEvent.keyDown(annual, { key: 'ArrowLeft' });
    expect(monthly).toHaveFocus();
    expect(monthly).toHaveAttribute('aria-selected', 'true');
    expect(price().amount).toBe('$4');
    fireEvent.keyDown(monthly, { key: 'ArrowRight' });
    expect(annual).toHaveFocus();
    expect(annual).toHaveAttribute('aria-selected', 'true');
    expect(price().amount).toBe('$3');
  });

  it('leaves Alt+Left to the browser', () => {
    renderPlans();
    const annual = screen.getByRole('tab', { name: /Annual/ });
    expect(fireEvent.keyDown(annual, { key: 'ArrowLeft', altKey: true })).toBe(true); // not prevented
    expect(annual).toHaveAttribute('aria-selected', 'true');
  });

  it('shows the active monthly interval for existing subscribers', () => {
    renderPlans({ user: USER, plan: { ...PRO, interval: 'month' } });
    expect(screen.getByRole('tab', { name: 'Monthly' })).toHaveAttribute('aria-selected', 'true');
    expect(price().amount).toBe('$4');
  });
});

describe('PlansView CTA states', () => {
  it('signed out: create-account on Free, Get Pro plus the sign-in hint on Pro', () => {
    const { props } = renderPlans({ user: null });
    fireEvent.click(freeCard().getByRole('button', { name: 'Create a free account' }));
    expect(props.onCreateAccount).toHaveBeenCalledTimes(1);
    expect(proCard().getByRole('button', { name: 'Get Pro' })).toBeEnabled();
    expect(screen.getByText('You’ll sign in first, then go straight to checkout.')).toBeInTheDocument();
  });

  it('free user: Free is the current plan (disabled) and Pro still sells', () => {
    renderPlans({ user: USER, plan: FREE });
    expect(freeCard().getByRole('button', { name: 'Current plan' })).toBeDisabled();
    expect(freeCard().queryByRole('button', { name: 'Create a free account' })).toBeNull();
    expect(proCard().getByRole('button', { name: 'Get Pro' })).toBeEnabled();
    expect(screen.queryByText(/You’ll sign in first/)).toBeNull();
  });

  it('pro user: Free reads Included in Pro and Pro offers Manage subscription', () => {
    const { props } = renderPlans({ user: USER, plan: PRO });
    expect(freeCard().getByRole('button', { name: 'Included in Pro' })).toBeDisabled();
    expect(proCard().getByRole('button', { name: 'Current plan' })).toBeDisabled();
    expect(proCard().queryByRole('button', { name: 'Get Pro' })).toBeNull();
    fireEvent.click(proCard().getByRole('button', { name: 'Manage subscription' }));
    expect(props.onManage).toHaveBeenCalledTimes(1);
  });

  it('says when Pro ends once nothing renews', () => {
    renderPlans({ user: USER, plan: { ...PRO, interval: null, expiresAt: '2027-01-20T12:00:00.000Z' } });
    expect(proCard().getByRole('button', { name: 'Pro until Jan 20, 2027' })).toBeDisabled();
    expect(proCard().getByRole('button', { name: 'Manage subscription' })).toBeEnabled();
  });

  it.each([
    ['month', 'Monthly', /Annual/, 'You’re billed monthly'],
    ['year', /Annual/, 'Monthly', 'You’re billed annually'],
  ])('a %s subscriber sees Current plan only on their own tab', (interval, own, other, label) => {
    renderPlans({ user: USER, plan: { ...PRO, interval } });
    expect(proCard().getByRole('button', { name: 'Current plan' })).toBeDisabled();
    fireEvent.click(screen.getByRole('tab', { name: other }));
    expect(proCard().queryByRole('button', { name: 'Current plan' })).toBeNull();
    expect(proCard().getByRole('button', { name: label })).toBeDisabled();
    expect(proCard().getByRole('button', { name: 'Manage subscription' })).toBeEnabled();
    fireEvent.click(screen.getByRole('tab', { name: own }));
    expect(proCard().getByRole('button', { name: 'Current plan' })).toBeDisabled();
  });

  it('leaves billing actions out of the local Pro account', () => {
    renderPlans({ user: { ...USER, isFixture: true }, plan: PRO });
    expect(proCard().getByRole('button', { name: 'Current plan' })).toBeDisabled();
    expect(proCard().queryByRole('button', { name: 'Manage subscription' })).toBeNull();
    expect(proCard().queryByRole('button', { name: 'Get Pro' })).toBeNull();
  });
});

describe('PlansView checkout', () => {
  it('Get Pro sends the selected interval', async () => {
    const onGetPro = vi.fn(async () => ({ ok: true }));
    renderPlans({ user: USER, onGetPro });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Get Pro' })); });
    expect(onGetPro).toHaveBeenLastCalledWith('year');
    fireEvent.click(screen.getByRole('tab', { name: 'Monthly' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Get Pro' })); });
    expect(onGetPro).toHaveBeenLastCalledWith('month');
  });

  it('reads Opening checkout… and stays disabled until the promise settles', async () => {
    const d = deferred();
    renderPlans({ user: USER, onGetPro: d.fn });
    fireEvent.click(screen.getByRole('button', { name: 'Get Pro' }));
    const btn = screen.getByRole('button', { name: 'Opening checkout…' });
    expect(btn).toBeDisabled();
    for (const tab of screen.getAllByRole('tab')) expect(tab).toBeDisabled();
    fireEvent.click(btn);
    expect(d.fn).toHaveBeenCalledTimes(1);
    await d.resolve({ ok: true });
    expect(screen.getByRole('button', { name: 'Get Pro' })).toBeEnabled();
    for (const tab of screen.getAllByRole('tab')) expect(tab).toBeEnabled();
  });

  it('an {error} result renders as an alert, and a later success clears it', async () => {
    let res = { error: 'Card declined' };
    const onGetPro = vi.fn(async () => res);
    renderPlans({ user: USER, onGetPro });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Get Pro' })); });
    const alert = screen.getByRole('alert');
    expect(alert).toHaveClass('plans-error');
    expect(alert).toHaveTextContent('Card declined');
    res = { ok: true };
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Get Pro' })); });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a failing Manage subscription surfaces the same way', async () => {
    const onManage = vi.fn(async () => ({ error: 'Could not open billing (500)' }));
    renderPlans({ user: USER, plan: PRO, onManage });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Manage subscription' })); });
    expect(screen.getByRole('alert')).toHaveTextContent('Could not open billing (500)');
  });

  it('Manage subscription is disabled while its promise is pending', async () => {
    const d = deferred();
    renderPlans({ user: USER, plan: PRO, onManage: d.fn });
    fireEvent.click(screen.getByRole('button', { name: 'Manage subscription' }));
    expect(screen.getByRole('button', { name: 'Manage subscription' })).toBeDisabled();
    await d.resolve({ ok: true });
    expect(screen.getByRole('button', { name: 'Manage subscription' })).toBeEnabled();
  });
});

describe('PlansView chrome', () => {
  it('the brand exits and the toolbar navigates to the other views', () => {
    const { props } = renderPlans();
    fireEvent.click(screen.getByRole('button', { name: 'PokerLab' }));
    expect(props.onExit).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Calculator' }));
    fireEvent.click(screen.getByRole('button', { name: 'Replayer' }));
    fireEvent.click(screen.getByRole('button', { name: 'Solver' }));
    expect(props.onNavigate.mock.calls.map(([v]) => v)).toEqual(['calc', 'replayer', 'solver']);
  });

  it('renders the shared theme/account slots, the title and the footer', () => {
    renderPlans();
    expect(screen.getByText('theme')).toBeInTheDocument();
    expect(screen.getByText('menu')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Plans & pricing' })).toBeInTheDocument();
    expect(screen.getByText('Cancel anytime.')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('each card lists its own features', () => {
    renderPlans();
    PRO_FEATURES.forEach((f) => expect(proCard().getByText(f)).toBeInTheDocument());
    expect(freeCard().getByText('500 saved hands')).toBeInTheDocument();
    expect(freeCard().getByText('GTO river solver')).toBeInTheDocument();
    expect(freeCard().queryByText('Exploit solver')).toBeNull();
    const info = proCard().getByRole('button', { name: /exploit solver/i });
    expect(info).toHaveAccessibleDescription(/opponent.*GTO/i);
  });

  it('routes to the sample demo without creating an account or starting checkout', () => {
    const { props } = renderPlans();
    const demo = screen.getByRole('link', { name: /Try Pro with sample hands/ });
    expect(demo).toHaveAttribute('href', '/demo');
    fireEvent.click(demo);
    expect(props.onNavigate).toHaveBeenCalledWith('demo');
    expect(props.onCreateAccount).not.toHaveBeenCalled();
    expect(props.onGetPro).not.toHaveBeenCalled();
  });

  it('explains how to access an over-limit archive after a downgrade', () => {
    renderPlans();
    const question = screen.getByText('Will I lose my hands if I downgrade?');
    fireEvent.click(question);
    const details = question.closest('details');
    expect(details).toHaveAttribute('open');
    expect(details).toHaveTextContent(/view and export/);
    expect(details).toHaveTextContent(/New replays pause/);
    expect(details).toHaveTextContent(/Session reports remain available/);
  });
});

describe('FeatureList', () => {
  it('renders one checked row per item', () => {
    const { container } = render(<FeatureList items={['a', 'b']} />);
    const rows = container.querySelectorAll('ul.plan-feats li');
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toBe('a');
    expect(rows[0].querySelector('svg')).toBeInTheDocument();
  });

  it('PRO_FEATURES leads with the everything-in-free line', () => {
    expect(PRO_FEATURES[0]).toBe('Everything in Free');
    expect(PRO_FEATURES.length).toBeGreaterThan(1);
  });
});

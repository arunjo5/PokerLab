import { render, screen, fireEvent, within } from '@testing-library/react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import App from './App.jsx';
import { AuthProvider, DEFAULT_LIMITS } from './AuthContext.jsx';
import { PlansView, PRO_FEATURES, freeFeatures, proFeatures } from './PlansView.jsx';
import { UpgradePrompt } from './UpgradePrompt.jsx';

class FakeWorker {
  constructor() { FakeWorker.instances.push(this); this.onmessage = null; this.posted = []; this.terminated = false; }
  postMessage(m) { this.posted.push(m); }
  terminate() { this.terminated = true; }
}
FakeWorker.instances = [];

const ok = (data) => ({ ok: true, status: 200, json: async () => data });
const fail = (status = 500) => ({ ok: false, status, json: async () => ({}) });

// url-substring router; first matching key wins, sane auth defaults
function mockFetch(routes = {}) {
  const fn = vi.fn(async (url, opts = {}) => {
    const u = String(url);
    for (const key of Object.keys(routes)) {
      if (u.includes(key)) {
        const h = routes[key];
        return typeof h === 'function' ? h(u, opts) : h;
      }
    }
    if (u.includes('/api/auth/session')) return ok({ user: null });
    if (u.includes('/api/auth/providers')) return ok({});
    if (u.includes('/api/auth/csrf')) return ok({ csrfToken: 'tok' });
    return fail(404);
  });
  global.fetch = fn;
  return fn;
}

const status = (over = {}) => ok({ plan: 'free', saveCap: 500, saved: 0, billingEnabled: true, ...over });
const FREE_PLAN = { plan: 'free', interval: null, saveCap: 500, saved: 0, hasCustomer: false, billingEnabled: true };

// deliberately unround so a hardcoded number would stand out
const LIMITS = {
  free: { saveCap: 1000, shareLinks: 2, ranges: 9, solves: 7 },
  pro: { saveCap: 12345, shareLinks: 900, ranges: 42, solves: 43 },
};

function renderPlans(over = {}) {
  const props = {
    onExit: vi.fn(),
    onNavigate: vi.fn(),
    themeToggle: <button>theme</button>,
    userMenu: <button>menu</button>,
    user: null,
    plan: FREE_PLAN,
    onGetPro: vi.fn(async () => ({ ok: true })),
    onCreateAccount: vi.fn(),
    onManage: vi.fn(async () => ({ ok: true })),
    ...over,
  };
  return { ...render(<PlansView {...props} />), props };
}

function expectRows(region, labels) {
  const rows = within(region).getAllByRole('listitem');
  expect(rows).toHaveLength(labels.length);
  labels.forEach((label, index) => {
    expect(within(rows[index]).getByText(label)).toBeInTheDocument();
  });
}

const card = name => screen.getByRole('region', { name });

function openComparison() {
  const summary = screen.getByText('Compare all features');
  expect(summary.closest('details')).not.toHaveAttribute('open');
  fireEvent.click(summary);
  const table = within(screen.getByRole('table'));
  expect(table.getAllByRole('columnheader').map(th => th.textContent)).toEqual(['Feature', 'Free', 'Pro']);
  return (name, free, pro) => {
    const row = table.getByRole('rowheader', { name }).closest('tr');
    expect(within(row).getAllByRole('cell').map(td => td.textContent)).toEqual([free, pro]);
  };
}

beforeEach(() => {
  window.history.replaceState(null, '', '/calculator');
  sessionStorage.clear();
  localStorage.clear();
  FakeWorker.instances = [];
  vi.stubGlobal('Worker', FakeWorker);
  mockFetch();
});

afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

describe('freeFeatures / proFeatures', () => {
  it('keeps each pricing card to five features and shows the corresponding save cap', () => {
    expect(freeFeatures(LIMITS)).toEqual([
      'Equity calculator',
      'Pot odds & MDF',
      'Hand replayer & imports',
      'GTO river solver',
      '1,000 saved hands',
    ]);
    expect(proFeatures(LIMITS)).toEqual([
      'Everything in Free',
      'Exploit solver',
      'Session analytics',
      '12,345 saved hands',
      'Permanent short links',
    ]);
  });

  it('uses the default save caps before status data arrives', () => {
    expect(freeFeatures()).toContain('500 saved hands');
    expect(proFeatures()).toContain('10,000 saved hands');
    expect(freeFeatures()).toEqual(freeFeatures(DEFAULT_LIMITS));
    expect(PRO_FEATURES).toEqual(proFeatures());
    expect(PRO_FEATURES).toEqual(proFeatures(DEFAULT_LIMITS));
  });
});

describe('PlansView pricing cards and comparison', () => {
  it('shows the correct caps and Pro-only tools when no limits are provided', () => {
    renderPlans();
    expectRows(card('Free plan'), freeFeatures());
    expectRows(card('Pro plan'), PRO_FEATURES);
    const row = openComparison();
    row('Exploit solver', '—', 'Included');
    row('Session analytics', 'VPIP, PFR & 3-bet', 'Full');
    row('Opponent profiles', '3 players', 'Unlimited');
    row('Session review', 'Top 5 hands', 'All flagged hands');
    row('Training exercises', '20 per day', 'Unlimited');
    row('Mistake bank', '25 spots', 'Unlimited');
    row('Training history', 'Last 5 sessions', 'Full history');
    row('Session screening', 'Unlimited', 'Unlimited');
    expect(screen.queryByText('Hands per import')).toBeNull();
    row('Saved hands', '500', '10,000');
    row('Saved ranges', '10', '200');
    row('Saved solves', '10', '200');
    row('Standard share links', 'Included', 'Included');
    row('Permanent short links', '0', '500');
  });

  it('keeps session screening unlimited when storage limits change', () => {
    renderPlans({ plan: { ...FREE_PLAN, limits: LIMITS } });
    expectRows(card('Free plan'), freeFeatures(LIMITS));
    expectRows(card('Pro plan'), proFeatures(LIMITS));
    const row = openComparison();
    row('Session screening', 'Unlimited', 'Unlimited');
    row('Saved hands', '1,000', '12,345');
    row('Saved ranges', '9', '42');
    row('Saved solves', '7', '43');
    row('Permanent short links', '2', '900');
  });

  it('formats thousands consistently in all numeric rows', () => {
    const limits = { free: DEFAULT_LIMITS.free, pro: { saveCap: 20000, shareLinks: 1500, ranges: 2000, solves: 3000 } };
    renderPlans({ plan: { ...FREE_PLAN, limits } });
    expect(within(card('Pro plan')).getByText('20,000 saved hands')).toBeInTheDocument();
    const row = openComparison();
    row('Saved hands', '500', '20,000');
    row('Saved ranges', '10', '2,000');
    row('Saved solves', '10', '3,000');
    row('Permanent short links', '0', '1,500');
  });

  it('a pro subscriber sees the same cap-driven rows', () => {
    renderPlans({ plan: { ...FREE_PLAN, plan: 'pro', limits: LIMITS }, user: { name: 'user_test01' } });
    expectRows(card('Pro plan'), proFeatures(LIMITS));
    expect(within(card('Pro plan')).getByRole('button', { name: 'Current plan' })).toBeDisabled();
  });
});

describe('UpgradePrompt feature rows', () => {
  it('lists the handed-in pro caps minus the everything-in-free line', () => {
    render(<UpgradePrompt open cap={1000} limits={LIMITS} onClose={vi.fn()} onCompare={vi.fn()} onUpgrade={vi.fn()} />);
    expectRows(screen.getByRole('dialog'), proFeatures(LIMITS).slice(1));
    expect(screen.getByText('12,345 saved hands')).toBeInTheDocument();
  });

  it('falls back to the built-in caps with no limits prop', () => {
    render(<UpgradePrompt open cap={25} onClose={vi.fn()} onCompare={vi.fn()} onUpgrade={vi.fn()} />);
    expectRows(screen.getByRole('dialog'), PRO_FEATURES.slice(1));
  });
});

describe('plans page caps come from /api/billing/status', () => {
  it('updates the pricing cards and full comparison with server-supplied limits', async () => {
    mockFetch({ '/api/billing/status': status({ limits: LIMITS }) });
    render(<AuthProvider><App /></AuthProvider>);
    fireEvent.click(screen.getByRole('button', { name: 'Pricing' }));
    expect(screen.getByRole('heading', { name: 'Plans & pricing' })).toBeInTheDocument();
    expect(await screen.findByText('12,345 saved hands')).toBeInTheDocument();
    expectRows(card('Free plan'), freeFeatures(LIMITS));
    expectRows(card('Pro plan'), proFeatures(LIMITS));
    const row = openComparison();
    row('Saved ranges', '9', '42');
    row('Saved solves', '7', '43');
    row('Permanent short links', '2', '900');
  });

  it('keeps the built-in caps when the status carries none', async () => {
    mockFetch({ '/api/billing/status': status() });
    render(<AuthProvider><App /></AuthProvider>);
    fireEvent.click(await screen.findByRole('button', { name: 'Pricing' }));
    expectRows(card('Free plan'), freeFeatures(DEFAULT_LIMITS));
    expectRows(card('Pro plan'), PRO_FEATURES);
  });
});

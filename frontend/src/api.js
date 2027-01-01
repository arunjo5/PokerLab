// The account on screen. All tabs share one cookie, so the server refuses a
// request with 409 if another tab has signed in as someone else.
let account = null;
export const setApiAccount = id => { account = id || null; };

// fetch wrapper for /api: { ok: true, ...json } or { ok: false, status, error, code }
export async function fetchBatch(url, { retryLimit = 0, onWait, ...options } = {}) {
  if (account) options.headers = { ...options.headers, 'X-PokerLab-Account': account };
  for (let attempt = 0; ; attempt++) {
    let response;
    try { response = await fetch(url, options); }
    catch (e) {
      // Every browser words this differently, like "Failed to fetch". Callers have their own text.
      throw options.signal?.aborted ? e : new Error('', { cause: e });
    }
    // the session may have ended, or another account signed in
    if ([401, 409].includes(response.status)) window.dispatchEvent(new Event('pokerlab:refused'));
    const seconds = response.status === 429 && Number(response.headers?.get('Retry-After'));
    if (!(seconds > 0 && seconds <= 65) || attempt >= retryLimit) return response;
    const { signal } = options;
    signal?.throwIfAborted();
    onWait?.(seconds);
    await new Promise((resolve, reject) => {
      const abort = () => { clearTimeout(timer); reject(signal.reason); };
      const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve(); }, seconds * 1000);
      signal?.addEventListener('abort', abort, { once: true });
    });
  }
}

const ENDED = 'Your session ended. Sign in again, then retry.';

export async function apiCall(url, opts) {
  try {
    const r = await fetchBatch(url, { credentials: 'include', ...opts });
    // A success that was cut off on the way must not pass for an empty answer.
    const data = await (r.ok ? r.json() : r.json().catch(() => ({})));
    if (!r.ok) return { ok: false, status: r.status, error: r.status === 401 ? ENDED : data.error || `Request failed (${r.status})`, code: data.code, cap: data.cap, plan: data.plan };
    return { ok: true, ...data };
  } catch {
    return { ok: false, status: 0, error: 'Network error' };
  }
}

// a row that is already gone counts as deleted
export async function apiDelete(url) {
  const res = await apiCall(url, { method: 'DELETE' });
  return res.status === 404 ? { ok: true } : res;
}

export const jsonBody = (body) => ({ headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

export async function resetAccountData(account, body) {
  const res = await fetchBatch('/api/account/data', {
    method: 'POST', credentials: 'include',
    headers: { 'Content-Type': 'application/json', 'X-PokerLab-Account': account },
    body: JSON.stringify(body),
  });
  const result = await res.json().catch(() => null);
  if (res.status === 401) throw new Error(ENDED);
  if (!res.ok || result?.ok !== true) throw new Error(result?.error || 'Could not confirm the change. Refresh and check your settings.');
}

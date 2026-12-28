// fetch wrapper for /api: { ok: true, ...json } or { ok: false, status, error, code }
export async function fetchBatch(url, { retryLimit = 0, onWait, ...options } = {}) {
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(url, options);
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

export async function apiCall(url, opts) {
  try {
    const r = await fetchBatch(url, { credentials: 'include', ...opts });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) return { ok: false, status: r.status, error: data.error || `Request failed (${r.status})`, code: data.code, cap: data.cap, plan: data.plan };
    return { ok: true, ...data };
  } catch {
    return { ok: false, status: 0, error: 'Network error' };
  }
}

export const jsonBody = (body) => ({ headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

export async function resetAccountData(account, body) {
  const res = await fetch('/api/account/data', {
    method: 'POST', credentials: 'include',
    headers: { 'Content-Type': 'application/json', 'X-PokerLab-Account': account },
    body: JSON.stringify(body),
  });
  const result = await res.json().catch(() => null);
  if (!res.ok || result?.ok !== true) throw new Error(result?.error || 'Could not confirm the change. Refresh and check your settings.');
}

// CSP/security-header regression checks for frontend/vercel.json, the theme
// script in index.html, and backend/vercel.json.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');

const html = read('../index.html');
const feVercel = JSON.parse(read('../vercel.json'));
const beVercel = JSON.parse(read('../../backend/vercel.json'));

const headerMap = (vercel) => {
  const rule = (vercel.headers || []).find((r) => r.source === '/(.*)');
  expect(rule).toBeDefined();
  return Object.fromEntries(rule.headers.map(({ key, value }) => [key, value]));
};

describe('frontend CSP and pre-paint theme', () => {
  it('loads the theme synchronously in the head without inline scripts', () => {
    expect(html.match(/<script(?![^>]*\bsrc=)[^>]*>/g)).toBeNull();
    expect(html.split('</head>')[0]).toContain('<script src="/theme.js"></script>');
    expect(read('../public/theme.js')).toContain('holdem_theme_v1');
  });

  it('allows only first-party script sources', () => {
    const csp = headerMap(feVercel)['Content-Security-Policy'];
    expect(csp.split(';').map(rule => rule.trim())).toContain("script-src 'self'");
  });
});

describe('frontend vercel.json', () => {
  it('parses and rewrites /api/* to the pokerlab backend', () => {
    expect(() => JSON.parse(read('../vercel.json'))).not.toThrow();
    const rw = feVercel.rewrites.find((r) => r.source === '/api/:path*');
    expect(rw.destination).toBe('https://pokerlab-backend.vercel.app/api/:path*');
  });

  // rewrite sources match exact paths only, so /calculator/ would be the host's 404
  it('redirects a trailing slash away', () => {
    expect(feVercel.trailingSlash).toBe(false);
  });

  it('keeps the hardening headers on every path', () => {
    const h = headerMap(feVercel);
    expect(h['X-Content-Type-Options']).toBe('nosniff');
    expect(h['X-Frame-Options']).toBe('DENY');
    expect(h['Strict-Transport-Security']).toBe('max-age=63072000; includeSubDomains; preload');
    expect(h['Referrer-Policy']).toBe('strict-origin-when-cross-origin');
    expect(h['Permissions-Policy']).toBe('camera=(), microphone=(), geolocation=()');
  });

  it('lets browsers keep hashed files for a day, and nothing else', () => {
    const cached = feVercel.headers.flatMap(({ source, headers }) => headers
      .filter(({ key }) => key === 'Cache-Control').map(({ value }) => [source, value]));
    // the 404 of a removed file gets this header too, so a long life would outlast a rollback
    expect(cached).toEqual([['/assets/(.*)', 'public, max-age=86400']]);
  });

  it('locks down the CSP fetch directives', () => {
    const csp = headerMap(feVercel)['Content-Security-Policy'];
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'self'");
  });
});

describe('backend vercel.json', () => {
  it('keeps its security headers', () => {
    const h = headerMap(beVercel);
    expect(h['X-Frame-Options']).toBe('DENY');
    expect(h['Content-Security-Policy']).toBe("frame-ancestors 'none'");
    expect(h['X-Content-Type-Options']).toBe('nosniff');
    expect(h['Strict-Transport-Security']).toBe('max-age=63072000; includeSubDomains; preload');
    expect(h['Referrer-Policy']).toBe('strict-origin-when-cross-origin');
    expect(h['Permissions-Policy']).toBe('camera=(), microphone=(), geolocation=()');
  });
});

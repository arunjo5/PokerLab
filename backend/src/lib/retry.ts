// A lost race arrives as P2034 from a model call, as P2010 from raw SQL and,
// for a deadlock in a model call, as an error without a code. P2003 means
// that a referenced row was deleted after it was checked.
export function lostRace(error: unknown) {
  const { code, meta, message } = (error ?? {}) as { code?: string; meta?: { code?: string }; message?: string }
  if (code === 'P2010') return ['40001', '40P01'].includes(meta?.code ?? '')
  return code ? ['P2002', 'P2003', 'P2034'].includes(code) : !!message?.includes('code: "40P01"')
}

// Shared with Local Pro, which cannot load next/server.
export function cleanName(s: string): string {
  let out = ''
  for (const ch of s.normalize('NFC')) {
    const c = ch.codePointAt(0) as number
    if (
      c < 0x20 ||
      (c >= 0x7f && c <= 0x9f) ||
      (c >= 0x200b && c <= 0x200f) ||
      (c >= 0x202a && c <= 0x202e) ||
      (c >= 0x2060 && c <= 0x2064) ||
      (c >= 0x2066 && c <= 0x2069) ||
      c === 0x061c ||
      c === 0xfeff
    ) {
      continue
    }
    out += ch
  }
  return out
}

// Postgres refuses NUL and half an emoji in text, and Prisma cannot read
// JSON nested more than 127 levels deep.
const unstorable = /\0|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/
export function storable(value: unknown, depth = 0): boolean {
  if (typeof value === 'string') return !unstorable.test(value)
  if (!value || typeof value !== 'object') return true
  return depth < 100 && Object.entries(value).every(([key, v]) => !unstorable.test(key) && storable(v, depth + 1))
}

// Postgres prints 1e308 as 309 digits on every read, so count those.
export const jsonLength = (value: unknown) => JSON.stringify(value, (_, v) => {
  const exponent = typeof v === 'number' && String(v).split('e')[1]
  return exponent ? v + '0'.repeat(Math.abs(Number(exponent))) : v
}).length

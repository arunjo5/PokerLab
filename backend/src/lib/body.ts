import { NextResponse } from 'next/server'
import { storable } from './text'

export { cleanName, jsonLength } from './text'

export async function readJsonBody(
  request: Request,
  maxBytes: number
): Promise<{ data?: any; error?: NextResponse }> {
  // reject on declared size before buffering the whole body
  const declared = Number(request.headers.get('content-length') || 0)
  if (declared > maxBytes) {
    return { error: NextResponse.json({ error: 'Payload too large' }, { status: 413 }) }
  }
  const raw = await request.text()
  if (Buffer.byteLength(raw, 'utf8') > maxBytes) {
    return { error: NextResponse.json({ error: 'Payload too large' }, { status: 413 }) }
  }
  try {
    const data = (raw ? JSON.parse(raw) : null) ?? {}
    if (storable(data)) return { data }
  } catch { /* not JSON */ }
  return { error: NextResponse.json({ error: 'Invalid JSON' }, { status: 400 }) }
}

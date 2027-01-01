import { createHash } from 'node:crypto'
import { deflateRawSync, inflateRawSync } from 'node:zlib'
import { SESSION_BYTES, SessionError, type Batch, type Measurement } from './sessionData'

export const uploadLifetime = 24 * 60 * 60 * 1000

type Header = {
  offset: number; count: number; signature: string; digest: string
  publishedId: string | null; expiresAt: Date
}
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')

// Neither an import date nor a game ID identifies an attempt to upload a
// file. Bind every retry to one exact sequence of requests and source.
export function uploadStep(batch: Batch, prior: Header[]) {
  const { session, items, offset, final, expected } = batch
  const { id, label, playedAt, importedAt } = session
  const signature = hash([id, label, playedAt, importedAt, expected])
  const digest = hash([offset, final, items])
  const expiresAt = prior[0]?.expiresAt ?? new Date(Date.now() + uploadLifetime)
  const header = { uploadId: batch.uploadId!, offset, count: items.length, signature, digest, expiresAt }
  const pending = { id, label, hands: offset + items.length, complete: false }
  let end = 0
  for (const part of prior) {
    if (part.signature !== signature || (part.offset === offset && part.digest !== digest)) {
      throw new SessionError('The upload changed. Reopen the file and save it again.')
    }
    // After publication the full payload has been removed. The same final
    // request can still recover its receipt if the connection was lost.
    if (part.publishedId) {
      if (final && part.offset === offset) return { header, publishedId: part.publishedId }
      if (!offset) return { header, restart: true, pending }
      break
    }
    if (part.offset !== end) break
    if (part.offset === offset) return { header, duplicate: true, pending }
    end += part.count
  }
  if (offset !== end) throw new SessionError('An earlier batch is missing. Reimport the whole file to finish saving.')
  return { header, pending: final ? undefined : pending }
}

export function encodePart(items: Measurement[]) {
  const bytes = Buffer.from(JSON.stringify(items))
  if (bytes.length > SESSION_BYTES) throw new SessionError('Upload batch too large.', 413)
  return Buffer.from(deflateRawSync(bytes, { level: 3 }))
}

export function decodePart(payload: Uint8Array): Measurement[] {
  return JSON.parse(inflateRawSync(payload, { maxOutputLength: SESSION_BYTES }).toString())
}

export function assertUnique(items: Measurement[], seen: Set<string>) {
  for (const item of items) {
    if (seen.has(item.handId)) throw new SessionError('The uploaded log contains duplicate hands. Reopen the file and retry.')
    seen.add(item.handId)
  }
}

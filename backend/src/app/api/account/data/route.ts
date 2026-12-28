import { NextRequest } from 'next/server'
import { readJsonBody } from '@/lib/body'
import { userGate } from '@/lib/gate'
import { playerFailure, playerJson, resetIdentity } from '@/lib/playerStore'
import { isDataReset, resetPokerData } from '@/lib/pokerData'
import { prisma } from '@/lib/prisma'

export async function POST(request: NextRequest) {
  try {
    // As with account recovery, accept the same-origin frontend proxy and
    // reject HTML forms and requests from sibling subdomains.
    const site = request.headers.get('sec-fetch-site')
    const origin = request.headers.get('origin')
    if (site ? site !== 'same-origin' : !origin ||
      (origin !== new URL(request.url).origin && origin !== process.env.APP_URL?.replace(/\/+$/, ''))) {
      return playerJson({ error: 'Forbidden' }, 403)
    }
    if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      return playerJson({ error: 'Expected JSON.' }, 415)
    }
    const gate = await userGate(request, 'save')
    if (gate.error) return gate.error
    // A different account may have signed in since this tab opened.
    if (request.headers.get('x-pokerlab-account') !== gate.userId) {
      return playerJson({ error: 'Your account changed. Refresh the page and try again.' }, 409)
    }
    const { data, error } = await readJsonBody(request, 4096)
    if (error) return error

    if (isDataReset(data)) {
      await resetPokerData(prisma, gate.userId)
    } else if (data?.op === 'unlinkSelf' || data?.op === 'resetIdentity') {
      await resetIdentity(gate.userId, data)
    } else {
      return playerJson({ error: 'Invalid data reset request.' }, 400)
    }
    return playerJson({ ok: true })
  } catch (error) { return playerFailure(error) }
}

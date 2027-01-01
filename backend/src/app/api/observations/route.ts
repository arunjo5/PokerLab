import { NextRequest } from 'next/server'
import { validSession } from '@/lib/bankroll'
import { readJsonBody } from '@/lib/body'
import { userGate } from '@/lib/gate'
import { getPlan } from '@/lib/plan'
import { observationInputs, PLAYER_BYTES, validRef } from '@/lib/players'
import { playerFailure, playerJson, readObservations, recordHands } from '@/lib/playerStore'

export async function GET(request: NextRequest) {
  try {
    const gate = await userGate(request, 'read')
    if (gate.error) return gate.error
    const params = request.nextUrl.searchParams
    const sessionId = params.get('sessionId'), cursor = params.get('cursor')
    if ((sessionId !== null && !validSession(sessionId)) || (cursor !== null && !validRef(cursor))) {
      return playerJson({ error: 'Invalid observation filter.' }, 400)
    }
    const { plan } = await getPlan(gate.userId)
    return playerJson(await readObservations(gate.userId, plan === 'pro', cursor, sessionId))
  } catch (error) { return playerFailure(error) }
}

export async function POST(request: NextRequest) {
  try {
    const gate = await userGate(request, 'save')
    if (gate.error) return gate.error
    const parsed = await readJsonBody(request, PLAYER_BYTES)
    if (parsed.error) return parsed.error
    const reported = request.nextUrl.searchParams.get('reported') === '1'
    return playerJson(await recordHands(gate.userId, observationInputs(parsed.data), reported, parsed.data.uncounted))
  } catch (error) { return playerFailure(error) }
}

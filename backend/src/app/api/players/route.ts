import { NextRequest } from 'next/server'
import { readJsonBody } from '@/lib/body'
import { userGate } from '@/lib/gate'
import { getPlan } from '@/lib/plan'
import { PLAYER_BYTES } from '@/lib/players'
import { playerFailure, playerJson, readPlayers, updatePlayers } from '@/lib/playerStore'

export async function GET(request: NextRequest) {
  try {
    const gate = await userGate(request, 'read')
    if (gate.error) return gate.error
    const { plan } = await getPlan(gate.userId)
    return playerJson(await readPlayers(gate.userId, plan === 'pro'))
  } catch (error) { return playerFailure(error) }
}

export async function POST(request: NextRequest) {
  try {
    const gate = await userGate(request, 'save')
    if (gate.error) return gate.error
    const parsed = await readJsonBody(request, PLAYER_BYTES)
    if (parsed.error) return parsed.error
    const { plan } = await getPlan(gate.userId)
    return playerJson(await updatePlayers(gate.userId, parsed.data, plan === 'pro'))
  } catch (error) { return playerFailure(error) }
}

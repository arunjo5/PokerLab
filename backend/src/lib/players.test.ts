import { describe, expect, it } from 'vitest'
import { checkSeats, directoryResponse, editDirectory, hiddenSeats, observationBudget, observationInputs, resetPlan, seatAssignments } from './players'
import { compactImport, expandHand, namedHand, profileNames, publicHand } from './handStorage'

const ref = (n: number) => n.toString(16).padStart(64, '0')
const person = (n: number, name: string) => ({ ref: ref(n), aliases: [name] })
const identify = (players: unknown[]) => ({ op: 'identify', players })
const hero = { ...person(1, 'Someone'), isSelf: true, name: 'Me' }

describe('private, reversible player identity', () => {
  it('preserves owner choices through later aliases and repeated uploads', () => {
    const before = editDirectory([], identify([hero, person(2, 'Ace')]), true)
    const rename = editDirectory(before, { op:'rename', profileId:before[1].id, name:'James' }, true)
    const command = identify([person(2,'River'), { ...person(3,'A'), isSelf:true }])
    const after = editDirectory(rename, command, true)
    expect(editDirectory(after, command, true)).toEqual(after)
    expect(after[0].refs.map(r => r.ref)).toEqual([ref(1),ref(3)])
    expect(after[1].name).toBe('James')
    expect(after[1].refs[0].aliases).toEqual(['Ace','River'])
    expect(before[1].name).toBe('Ace')
    expect(directoryResponse(after,true).profiles[0].refs[0]).not.toHaveProperty('slot')
  })

  it('never infers identity from matching names and checks both self and grouped merges', () => {
    const p = editDirectory([], identify([person(1,'James'),person(2,'James')]), true)
    expect(p).toHaveLength(2)
    const names = profileNames(p)
    expect(names.get(ref(1))).not.toEqual(names.get(ref(2)))
    const group = ref(10)
    const players = [1,2].map(n => ({...person(n,'Jim'), group}))
    const command = { ...identify(players), sameHand:[[ref(1),ref(2)]] }
    expect(() => editDirectory([], command, true)).toThrow(/same hand/)
    expect(() => editDirectory([], { ...command, players:[hero,{...person(2,'Alias'),isSelf:true}] }, true)).toThrow(/same hand/)
    const groupOnly = editDirectory([], identify(players), true)
    expect(() => checkSeats([ref(1),ref(2)],seatAssignments(groupOnly))).toThrow(/same hand/)
    expect(() => checkSeats([ref(1),ref(3)],seatAssignments(groupOnly))).toThrow(/Assign/)
  })

  it('renames and splits historical seats, rates and previews without rewriting the source hand', () => {
    const p = editDirectory([], identify([person(1,'James'),person(2,'Alias')]), true)
    const merged = editDirectory(p, {op:'merge',profileId:p[0].id,sourceId:p[1].id}, true)
    const row = { playerNames:['Alias'], replay:{ setup:{seats:[{name:'Alias'}]}, stats:{opp:{Alias:[1]}}, refs:[ref(2)] } }
    const renamed = namedHand(row, profileNames(merged))
    expect(renamed.playerNames).toEqual(['James'])
    expect(renamed.replay.setup.seats[0].name).toBe('James')
    expect(renamed.replay.stats.opp).toEqual({James:[1]})
    const split = editDirectory(merged, {op:'unlink',profileId:p[0].id,ref:ref(2)}, true)
    expect(namedHand(row,profileNames(split))).toEqual(row)
    expect(seatAssignments(split).get(ref(2))?.slot).toBe(1)
    expect(row.replay.setup.seats[0].name).toBe('Alias')
  })

  it('allows three tracked opponents on Free with any number of other identities', () => {
    const p = editDirectory([], identify([hero,...[2,3,4,5].map(i=>person(i,String(i)))]),true)
    expect(directoryResponse(p,false).profiles.map(r=>r.tracked)).toEqual([false,true,true,true,false])
    const command = { op:'track',profileId:p[4].id,tracked:true }
    expect(() => editDirectory(p,command,false)).toThrow(/Untrack/)
    const paused = editDirectory(p,{op:'track',profileId:p[1].id,tracked:false},false)
    expect(editDirectory(paused,command,false).map(r=>r.tracked)).toEqual([false,false,true,true,true])
    expect(directoryResponse(p,true).profiles[4].tracked).toBe(true)
  })

  it('never reassigns occupied slots after a deletion and keeps aliases on a statistics reset', () => {
    const before = editDirectory([], identify([hero,person(2,'James'),person(3,'Kim'),person(4,'Ace')]),true)
    const profileId = before[1].id
    const linked = editDirectory(before,{ op:'merge',profileId,sourceId:before[3].id },true)
    const reset = { op:'resetStats',profileId }
    expect(editDirectory(linked,reset,true)).toEqual(linked)
    const plan = resetPlan(linked,reset)!
    expect(plan.slots).toEqual(new Set([1,3]))
    expect(plan.refs).toEqual(new Set([ref(2),ref(4)]))
    const deleted = editDirectory(linked,{ op:'deleteOpponent',profileId },true)
    const after = editDirectory(deleted,identify([person(5,'Eli')]),true)
    expect(after.map(p => p.refs[0].slot)).toEqual([0,2,3])
  })

  it('requires an explicit bulk confirmation, rejects self and unknown IDs and preserves own identity', () => {
    const original = editDirectory([], identify([hero,person(2,'James')]),true)
    for (const body of [{op:'resetAll'}, {op:'resetAll',confirmation:'reset'}, {op:'resetAll',confirmation:'RESET',profileId:original[1].id},
      {op:'resetStats',profileId:original[0].id}, {op:'deleteOpponent',profileId:original[0].id}, {op:'deleteOpponent',profileId:'missing'}]) {
      expect(() => editDirectory(original,body,true)).toThrow()
    }
    expect(editDirectory(original,{op:'resetAll',confirmation:'RESET'},true)).toEqual([original[0]])
  })

  it('masks stale backfills under both a nickname and its display name without exposing mask metadata', () => {
    const people = editDirectory([], identify([hero,person(2,'James'),person(3,'Pat')]),true)
    const reset = resetPlan(people,{ op:'resetStats',profileId:people[1].id })!
    const replay = { refs:[ref(1),ref(2),ref(3)], setup:{ seats:[{name:'Me'},{name:'Ace'},{name:'Pat'}] },
      stats:{ opp:{ Ace:[1], James:[1], Pat:[1] } } }
    const mask = hiddenSeats(replay,reset)!
    expect(mask).toEqual({hidden:[1],labels:['Ace']})
    const row = { replay:{ ...replay, hiddenOpponents:mask.hidden } }
    expect(namedHand(row, profileNames(people)).replay.stats.opp).toEqual({Pat:[1]})
    expect(publicHand(row).replay).not.toHaveProperty('hiddenOpponents')
    expect(namedHand({ replay:{...row.replay,hiddenOpponents:[0,1,2]} },new Map()).replay.stats.opp).toEqual({})
  })
})

describe('bounded observations and compact replay storage', () => {
  const hand = {handKey:ref(4),sessionId:'abc',format:'heads-up',playedAt:null,unit:'€',
    seats:[{ref:ref(1),stats:[0,255,100000]},{ref:ref(2),stats:[]}]}
  it('leaves the optional archive budget disabled unless explicitly configured', () => {
    expect(observationBudget(undefined)).toBeNull()
    expect(observationBudget('')).toBeNull()
    expect(observationBudget('2000')).toBe(2000)
    for (const bad of ['-1','0','1.1','false','1e4']) expect(() => observationBudget(bad)).toThrow()
  })

  it('accepts anonymized counters but rejects arbitrary payloads, IDs and impossible dates', () => {
    expect(observationInputs({hands:[hand]})).toEqual([hand])
    for (const bad of [{handKey:'local'}, {playedAt:'2025-02-31T00:00:00.000Z'}, {raw:'secret'},
      {format:'unknown'}, {unit:'usd'}, ...[[-1],[0.5],[100001],Array(25).fill(0)].map(stats =>
        ({seats:[{ref:ref(1),stats},hand.seats[1]]}))]) {
      expect(() => observationInputs({hands:[{...hand,...bad}]})).toThrow()
    }
    expect(() => observationInputs({hands:Array(251).fill(hand)})).toThrow()
  })

  it('removes only exact redundant cards and restores the original shape on read', () => {
    const cards = [1,2], board = [4,5,6]
    const replay = {setup:{seats:[{cards},{}]},board,refs:[ref(1),ref(2)],observationKey:ref(3)}
    const row = {isReplay:true,players:[{kind:'hand',hand:cards},null],board,replay}
    const slim = compactImport(row)
    expect(slim.players).toEqual([])
    expect(expandHand(slim)).toEqual(row)
    expect(compactImport({...row,board:[42]}).players).toEqual(row.players)
    expect(publicHand(row).replay).toEqual({setup:replay.setup,board})
    expect(publicHand({...row,handId:'pn:'+ref(3)}).handId).toBeNull()
  })
})

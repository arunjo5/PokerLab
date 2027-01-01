import { describe, expect, it } from 'vitest'
import {
  checkSeats, directoryResponse, editDirectory, forgetReplayIdentity, hiddenSeats, identityPlan,
  observationBudget, observationInputs, PlayerError, resetPlan, seatAssignments, type Profile,
} from './players'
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

  it('keeps IDs where the owner moved them while an import was open', () => {
    const before = editDirectory([], identify([hero, person(2,'James'), person(3,'Jimmy')]), true)
    const [me, james, jimmy] = before
    // An open import sends the profiles it read with the file.
    const save = (people: Profile[]) => identify(people.flatMap(({ id, name, isSelf, refs }) =>
      refs.map(({ ref, aliases }) => ({ ref, aliases, name, isSelf, profileId:id }))))
    const merged = editDirectory(before, { op:'merge', profileId:james.id, sourceId:jimmy.id }, true)
    expect(editDirectory(merged, save(before), true)).toEqual(merged)
    const split = editDirectory(merged, { op:'unlink', profileId:james.id, ref:ref(3) }, true)
    expect(editDirectory(split, save(merged), true)).toEqual(split)
    const mine = editDirectory(before, { op:'merge', profileId:me.id, sourceId:james.id }, true)
    const notMine = editDirectory(mine, { op:'unlink', profileId:me.id, ref:ref(2) }, true)
    expect(editDirectory(notMine, save(mine), true)).toEqual(notMine)
    const matched = editDirectory(split, identify([{ ...person(4,'Guest'), profileId:james.id }]), true)
    expect(matched[1].refs.map(r => r.ref)).toEqual([ref(2),ref(4)])
    // A second ID of your own that was saved as an opponent has to be merged first.
    const own = identify([{ ...person(2,'James'), profileId:james.id, isSelf:true }])
    expect(() => editDirectory(before, own, true)).toThrow(/saved as another player/)
    expect(editDirectory(mine, own, true)).toEqual(mine)
  })

  it('does not turn a saved opponent into the owner when the browser could not load the profiles', () => {
    const people = editDirectory([], identify([hero,person(2,'Bo')]), true)
    const claim = (n: number, name: string) => editDirectory(people, identify([{ ...person(n,name), isSelf:true }]), true)
    expect(() => claim(2,'Bo')).toThrow(PlayerError)
    expect(claim(1,'Someone')).toEqual(people)
    expect(claim(3,'Phone')[0].refs.map(r => r.ref)).toEqual([ref(1),ref(3)])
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

  it('says why another player cannot be the owner, and only suggests a merge if they never met', () => {
    const people = editDirectory([], identify([hero,person(2,'Bo')]), true)
    const claim = (n: number, name: string, sameHand: string[][], profileId?: string) =>
      () => editDirectory(people, { ...identify([{ ...person(n,name), isSelf:true, profileId }]), sameHand }, true)
    const refused = (message: RegExp) => expect.objectContaining({ status:409, code:'seat_conflict', message:expect.stringMatching(message) })
    const met = refused(/^You’re saved as Me, who sat in the same hand.*“Move to separate profile” for Me/)
    expect(claim(2,'Bo',[[ref(3),ref(2),ref(1)]],people[1].id)).toThrow(met)
    expect(claim(3,'Cy',[[ref(1),ref(3)]])).toThrow(met)
    expect(claim(2,'Bo',[[ref(2),ref(3)]],people[1].id)).toThrow(refused(/^Bo is saved as another player.* merge/))
    expect(claim(3,'Cy',[[ref(2),ref(3)]])()[0].refs.map(r => r.ref)).toEqual([ref(1),ref(3)])
  })

  it('moves, tracks and forgets only the IDs that a change names, through any series of changes', () => {
    let seed = 7, people: Profile[] = []
    const pick = (n: number) => (seed = seed * 48271 % 2147483647) % n
    const seats = (list: Profile[]) => new Map(list.flatMap(p => p.refs.map(({ ref, slot }) => [ref, { slot, p }] as const)))
    const wrong: string[] = []
    for (let i = 0; i < 4000; i++) {
      const [a, b] = [pick(9), pick(9)].map(n => people[n % people.length])
      const player = person(1 + pick(12), 'P'), profileId = a?.id, chosen = (pick(4) ? a : b)?.refs[0].ref
      const command: { op: string; players?: unknown[]; ref?: string } = [
        identify([player]), identify([{ ...player, isSelf:!pick(9), ...(pick(3) && { profileId }) }]), { op:'link', ...player, profileId },
        { op:'merge', profileId, sourceId:b?.id }, { op:'track', profileId, tracked:!!pick(2) }, { op:'unlink', profileId, ref:chosen },
        { op:'deleteOpponent', profileId },
      ][pick(7)]
      const pro = !!pick(2), check = (ok: boolean, rule: string) => { if (!ok) wrong.push(rule + ': ' + JSON.stringify(command)) }
      let after: Profile[]
      try { after = editDirectory(people, command, pro) } catch (error) {
        check(error instanceof PlayerError, 'crashed')
        continue
      }
      const before = seats(people), now = seats(after), count = after.flatMap(p => p.refs).length
      check(now.size === count, 'an ID is in two profiles')
      check(new Set(Array.from(now.values(), r => r.slot)).size === count, 'two IDs share a slot')
      check(after.every(p => p.refs.length > 0), 'an empty profile is left')
      check(after.filter(p => p.isSelf).length < 2 && !after.some(p => p.isSelf && p.tracked), 'the owner is doubled or tracked')
      check(pro || after.filter(p => p.tracked).length < 4, 'Free tracks more than three')
      before.forEach((old, ref) => {
        const r = now.get(ref), merged = command.op === 'merge', named = ref === command.ref || (!!command.players && ref === player.ref)
        if (!r) return check(command.op === 'deleteOpponent' && old.p === a, 'an ID is lost')
        check(r.slot === old.slot, 'a slot changed')
        check(r.p.id === old.p.id || named || (merged && old.p === b), 'an ID moved')
        check(r.p.isSelf || !old.p.isSelf || command.op === 'unlink', 'the owner lost an ID')
        check(!pro || r.p.tracked || r.p.isSelf || !old.p.tracked || command.op === 'track' || (named && !merged), 'an opponent is no longer tracked')
      })
      people = after
    }
    expect(wrong.slice(0, 5)).toEqual([])
  })

  it('follows three opponents on Free, also after a merge of two others', () => {
    const five = editDirectory([], identify([1,2,3,4,5].map(n => person(n,'P' + n))), true)
    const tracked = (command: object) => editDirectory(five, command, false).map(p => p.tracked)
    expect(tracked({ op:'merge', profileId:five[3].id, sourceId:five[4].id })).toEqual([true,true,true,false])
    expect(tracked({ op:'merge', profileId:five[3].id, sourceId:five[0].id })).toEqual([true,true,true,false])
    // Repeating a choice changes nothing, even when all three places are taken.
    expect(tracked({ op:'track', profileId:five[0].id, tracked:true })).toEqual([true,true,true,false,false])
    expect(tracked({ op:'track', profileId:five[3].id, tracked:false })).toEqual([true,true,true,false,false])
    expect(() => tracked({ op:'track', profileId:five[3].id, tracked:true })).toThrow(/Untrack a player first/)
  })

  it('claims a seat, adds a known player’s new ID and refuses contradictory or oversized requests', () => {
    const [jo] = editDirectory([], identify([person(5,'Jo')]), true)
    expect(editDirectory([jo], identify([{ ...person(5,'Jo'), isSelf:true, profileId:jo.id }]), true)).toEqual([{ ...jo, isSelf:true, tracked:false }])
    const p = editDirectory([], identify([person(2,'Ann'),person(3,'Bob')]), true)
    const [ann, bob] = p, group = ref(9)
    const added = editDirectory(p, identify([{ ...person(4,'Cy'), profileId:ann.id }]), true)
    expect(added.map(r => r.refs.map(x => x.ref))).toEqual([[ref(2),ref(4)],[ref(3)]])
    for (const command of [
      identify([{ ...person(2,'Ann'), group, profileId:ann.id }, { ...person(3,'Bob'), group, profileId:bob.id }]),
      { op:'merge', profileId:ann.id, sourceId:ann.id }, { op:'track', profileId:ann.id, tracked:'yes' }, { op:'other', profileId:ann.id },
    ]) expect(() => editDirectory(p, command, true)).toThrow(/Invalid/)
    const names = (n: number) => Array.from({ length:40 }, (_, i) => String(n * 40 + i).padStart(100, 'x'))
    expect(editDirectory([], identify([{ ref:ref(1), aliases:names(0) }]), true)[0].refs[0].aliases).toEqual(names(0).slice(-32))
    expect(() => editDirectory([], identify(Array.from({ length:400 }, (_, n) => ({ ref:ref(n), aliases:names(n) }))), true)).toThrow(/too large/)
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

  it('refuses half an emoji, which Postgres cannot store, but accepts a whole one', () => {
    expect(() => editDirectory([], identify([person(1,'Dan \ud83c')]), true)).toThrow(/Invalid/)
    expect(editDirectory([], identify([person(1,'Dan \ud83c\udccf')]), true)[0].name).toBe('Dan \ud83c\udccf')
  })

  it('separates the only ID of the own profile, which can be a seat chosen by mistake', () => {
    const p = editDirectory([], identify([hero, person(2,'Ace')]), true)
    expect(() => editDirectory(p, { op:'unlink', profileId:p[1].id, ref:ref(2) }, true)).toThrow(/linked profile/)
    const after = editDirectory(p, { op:'unlink', profileId:p[0].id, ref:ref(1) }, true)
    expect(after).toMatchObject([p[1], { name:'Someone', isSelf:false, tracked:true, refs:p[0].refs }])
    const chosen = editDirectory(after, identify([{ ...person(2,'Ace'), profileId:p[1].id, isSelf:true }]), true)
    expect(chosen.map(r => r.isSelf)).toEqual([true,false])
  })

  it('gives merged players their own names back when they are separated', () => {
    const p = editDirectory([], identify([{ ...person(2,'xx'), name:'Dave' },{ ...person(3,'guest'), name:'Sarah' }]), true)
    const [dave,sarah] = p
    const merge = (list: Profile[]) => editDirectory(list, { op:'merge', profileId:dave.id, sourceId:list[1].id }, true)
    const unlink = (list: Profile[], n: number) => editDirectory(list, { op:'unlink', profileId:dave.id, ref:ref(n) }, true)
    const merged = merge(p)
    const split = unlink(merged,3)
    expect(split).toEqual([dave,{ ...sarah, id:expect.any(String) }])
    expect(unlink(merged,2)).toEqual([{ ...sarah, id:dave.id },{ ...dave, id:expect.any(String) }])
    const renamed = editDirectory(split, { op:'rename', profileId:split[1].id, name:'Sara' }, true)
    expect(unlink(merge(renamed),3).map(r => r.name)).toEqual(['Dave','Sara'])
    expect(JSON.stringify(directoryResponse(merged,true))).not.toContain('Sarah')
  })

  it('marks an ID that was moved out of the own player, not one separated from an opponent', () => {
    const p = editDirectory([], identify([hero, { ...person(2,'Ace'), isSelf:true }, person(3,'Kim'), person(4,'Kimmy')]), true)
    const separate = (list: Profile[], i: number, n: number) => editDirectory(list, { op:'unlink', profileId:list[i].id, ref:ref(n) }, true)
    const last = (list: Profile[]) => directoryResponse(list, true).profiles.at(-1)!.refs
    const moved = separate(p, 0, 2)
    expect(last(moved)).toEqual([{ ref:ref(2), aliases:['Ace'], other:true }])
    const linked = editDirectory(moved, { op:'merge', profileId:moved[1].id, sourceId:moved[2].id }, true)
    expect(last(separate(linked, 1, 4))).toEqual([{ ref:ref(4), aliases:['Kimmy'] }])
  })

  it('never ends a shortened name inside an emoji', () => {
    const long = 'c'.repeat(39) + '\u{1F0CF} from Friday', key = 'c'.repeat(39)
    const people = editDirectory([], identify([person(1,long),person(2,'Bob')]), true)
    const replay = { refs:[ref(1),ref(2)], setup:{seats:[{name:long},{name:'Bob'}]}, stats:{opp:{[key]:[1],Bob:[2]}} }
    const reset = resetPlan(people, {op:'resetAll',confirmation:'RESET'})!
    expect(hiddenSeats(replay,reset)?.labels).toEqual([key,'Bob'])
    expect(namedHand({replay},profileNames(people)).replay.stats.opp).toEqual({[key]:[1],Bob:[2]})
    expect(namedHand({replay:{...replay,hiddenOpponents:[0]}},profileNames(people)).replay.stats.opp).toEqual({Bob:[2]})
    const renamed = editDirectory(people, {op:'rename',profileId:people[0].id,name:'Jo'}, true)
    expect(namedHand({replay},profileNames(renamed)).replay.stats.opp).toEqual({Jo:[1],Bob:[2]})
  })

  it('keeps a seat without a profile apart from a profile with the same nickname', () => {
    const people = editDirectory([], identify([{...person(1,'Sam'),name:'Mike'}]), true)
    const row = { replay:{ refs:[ref(1),ref(2)], setup:{seats:[{name:'Sam'},{name:'Mike'}]}, stats:{opp:{Sam:[1],Mike:[2]}} } }
    const { replay } = namedHand(row, profileNames(people))
    expect(replay.stats.opp).toEqual({Mike:[1],'Mike · unlinked':[2]})
    expect(replay.setup.seats.map(s => s.name)).toEqual(['Mike','Mike'])
    const long = 'c'.repeat(28) + '\u{1F0CF}'
    const other = { replay:{ refs:[ref(2)], setup:{seats:[{name:long}]}, stats:{opp:{[long]:[1]}} } }
    const names = profileNames(editDirectory([], identify([person(1,long)]), true))
    expect(namedHand(other, names).replay.stats.opp).toEqual({['c'.repeat(28) + ' · unlinked']:[1]})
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

  it('adds a saved opponent to the owner only on request and never if they shared a hand', () => {
    const people = editDirectory([], identify([hero,person(2,'Phone'),person(3,'Cy')]), true)
    const seat = { ...person(2,'Me'), isSelf:true, profileId:people[1].id }
    const claim = (from: Profile[], more = {}) => editDirectory(from, { ...identify([seat, person(3,'Cy')]), ...more }, true)
    expect(() => claim(people)).toThrow(/merge/)
    expect(() => claim(people, { linkSelf:true, sameHand:[[ref(1),ref(2)]] })).toThrow(/same hand/)
    const linked = claim(people, { linkSelf:true, sameHand:[[ref(2),ref(3)]] })
    expect(linked.map(p => [p.name, p.isSelf, p.refs.map(r => r.slot)])).toEqual([['Me',true,[0,1]],['Cy',false,[2]]])
    // A retry of the same open import still names the profile that is gone.
    expect(claim(linked)).toEqual(linked)
    // A wrong tick can be undone like a merge.
    const split = editDirectory(linked, { op:'unlink', profileId:people[0].id, ref:ref(2) }, true)
    expect(directoryResponse(split, true).profiles.at(-1)).toMatchObject({ name:'Phone', isSelf:false, refs:[{ ref:ref(2), other:true }] })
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

  it('refuses to clear a profile whose linked IDs changed since it was shown', () => {
    const before = editDirectory([], identify([hero,person(2,'James'),person(3,'Jimmy')]),true)
    const profileId = before[1].id
    const linked = editDirectory(before,{ op:'merge',profileId,sourceId:before[2].id },true)
    for (const op of ['resetStats','deleteOpponent']) {
      expect(() => resetPlan(linked,{ op,profileId,refs:[ref(2)] })).toThrow(/changed/)
      expect(() => resetPlan(before,{ op,profileId,refs:[ref(2),ref(3)] })).toThrow(/changed/)
      // Older tabs do not send the list.
      for (const refs of [undefined,[ref(3),ref(2)]]) {
        expect(resetPlan(linked,{ op,profileId,refs })!.refs).toEqual(new Set([ref(2),ref(3)]))
      }
    }
    for (const body of [{ op:'deleteOpponent',profileId,refs:ref(2) },{ op:'resetAll',confirmation:'RESET',refs:[] }]) {
      expect(() => resetPlan(linked,body)).toThrow(/Invalid/)
    }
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

describe('forgetting personal player IDs', () => {
  const profiles = editDirectory([], identify([hero, person(2, 'Ace'), { ...person(3, 'Alt'), isSelf:true }]), true)
  const [me, other] = profiles
  const unlink = { op:'unlinkSelf', profileId:me.id, ref:ref(3) }
  const reset = { op:'resetIdentity', profileId:me.id, confirmation:'RESET IDENTITY' }

  it('forgets one ID without converting it to an opponent, including the last linked ID', () => {
    const first = identityPlan(profiles, unlink)
    expect(first.kept).toEqual([{ ...me, refs:[me.refs[0]] }, other])
    expect(first.refs).toEqual(new Set([ref(3)]))
    expect(first.slots).toEqual(new Set([2]))
    expect(() => identityPlan(first.kept, unlink)).toThrow(PlayerError)
    const last = identityPlan(first.kept, { ...unlink, ref:ref(1) })
    expect(last.kept).toEqual([other])
    expect(last.slots).toEqual(new Set([0]))
    expect(me.refs).toHaveLength(2)
  })

  it('forgets every self ID only with an explicit confirmation for the current profile', () => {
    const plan = identityPlan(profiles, reset)
    expect(plan).toMatchObject({ all:false, kept:[other], refs:new Set([ref(1),ref(3)]), slots:new Set([0,2]) })
    expect(() => identityPlan(plan.kept, reset)).toThrow(PlayerError)
    for (const command of [
      null, {}, {op:'resetAll',confirmation:'RESET'}, { ...reset, op:'deleteOpponent' },
      { ...reset, confirmation:undefined }, { ...reset, confirmation:'RESET' }, { ...reset, confirmation:'reset identity' },
      { ...reset, profileId:other.id }, { ...reset, profileId:'stale' }, { ...reset, ref:ref(1) },
      { ...unlink, profileId:other.id }, { ...unlink, ref:ref(2) }, { ...unlink, ref:'invalid' },
      { ...unlink, confirmation:'RESET IDENTITY' }, { ...unlink, unknown:true },
    ]) expect(() => identityPlan(profiles, command)).toThrow(PlayerError)
  })

  it('clears only matching replay seats and names, preserving existing masks and all gameplay', () => {
    const plan = identityPlan(profiles, unlink)
    const row = { playerNames:['Ace','Me','Kim'], replay:{
      refs:[ref(2),ref(3),null], hero:1, hiddenOpponents:[2], board:[4,5,6], actions:[{seat:1,type:'raise'}],
      setup:{ bb:2, seats:[{name:'Ace'},{name:'Alt',cards:[1,2]},{name:'Kim'}] },
      stats:{ hero:1, net:12, opp:{ Me:[1], Alt:[1], Ace:[1] } },
    } }
    const after = forgetReplayIdentity(row, plan)
    expect(after).toEqual({ playerNames:['Ace','You','Kim'], replay:{
      ...row.replay, refs:[ref(2),null,null], hiddenOpponents:[2,1],
      setup:{ bb:2, seats:[{name:'Ace'},{name:'You',cards:[1,2]},{name:'Kim'}] },
      stats:{ hero:1, net:12, opp:{ Ace:[1] } },
    } })
    expect(row.replay.setup.seats[1].name).toBe('Alt')
    expect(forgetReplayIdentity(after, plan)).toBe(after)
    const unlinked = { replay:{ ...row.replay, refs:[ref(2),ref(1),null] } }
    expect(forgetReplayIdentity(unlinked, plan)).toBe(unlinked)
    const legacy = { replay:{ setup:row.replay.setup } }
    expect(forgetReplayIdentity(legacy, plan)).toBe(legacy)
  })

  it('clears the own seat of hands without IDs only under a forgotten nickname', () => {
    const old = (hero: number | null, ...names: string[]) => ({ replay:{ hero, setup:{ seats:names.map(name => ({ name })) }, stats:{ net:12, opp:{ Ace:[1] } } } })
    const plan = identityPlan(profiles, unlink)
    const row = old(1, 'Ace', 'Alt ')
    expect(forgetReplayIdentity(row, plan).replay).toEqual({
      ...row.replay, hiddenOpponents:[1], setup:{ seats:[{name:'Ace'},{name:'You'}] } })
    // An opponent with the same nickname, an unknown seat and a nickname that is still linked.
    for (const other of [old(0, 'Ace', 'Alt'), old(null, 'Ace', 'Alt'), old(1, 'Ace', 'Someone')]) {
      expect(forgetReplayIdentity(other, plan)).toBe(other)
    }
    const shared = editDirectory(profiles, identify([{ ...person(1,'Alt'), profileId:me.id }]), true)
    expect(forgetReplayIdentity(row, identityPlan(shared, unlink))).toBe(row)
    expect(identityPlan(profiles, reset).names).toEqual(new Set(['Someone','Alt','Me']))
  })

  it('avoids duplicate labels when another player already uses You or the seat number', () => {
    const row = { replay:{ refs:[ref(3),ref(2)], hero:0, setup:{ seats:[{name:'Alt'},{name:'You'}] },
      stats:{ opp:{ You:[1] } } } }
    const plan = identityPlan([me,{...other,name:'Player 1'}], unlink)
    const { replay } = forgetReplayIdentity(row, plan)
    expect(replay.setup.seats).toEqual([{name:'Player 1 (2)'},{name:'You'}])
    expect(replay.stats).toEqual(row.replay.stats)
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
    const blank = {...hand,seats:[...hand.seats,{ref:null,stats:[]}]}
    expect(observationInputs({hands:[blank]})).toEqual([blank])
    expect(() => observationInputs({hands:[{...hand,seats:[hand.seats[0],{ref:null,stats:[1]}]}]})).toThrow()
    expect(observationInputs({hands:[],uncounted:[ref(5)]})).toEqual([])
    for (const uncounted of [[],['local'],ref(5),Array(5001).fill(ref(5))]) expect(() => observationInputs({hands:[],uncounted})).toThrow()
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

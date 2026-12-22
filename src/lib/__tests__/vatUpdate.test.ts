// lib/vat — updateVatRate întoarce rândul STOCAT (recenzia lotului C7c, a
// treia rundă). Editorul de cote își reface din el DOAR rândul salvat, în loc
// de o recitire completă care ștergea modificările nesalvate din celelalte
// grupe. (Prefixul VU: verificat cu grep în src/, tests/, e2e/, supabase/, docs
// și CLAUDE.md, nefolosit înainte.)
//
//   VU1  UPDATE pe (restaurant, grupă) urmat de `.select('*')`: întoarce ce a
//        scris serverul (10 pentru 9.999, `numeric(5,2)`). Mutația care pică:
//        `.select` scos (PostgREST nu mai întoarce rândul → refuz, nu succes).
//   VU2  0 rânduri scrise = Error 42501 („Nu ai drepturi…”), nu succes — un
//        UPDATE refuzat de RLS răspunde „ok” cu zero rânduri; eroarea
//        serverului urcă ca Error real, cu `code`. Mutația care pică:
//        `zeroRowsAsDenied` scos (rezolva cu `undefined`).
import { describe, it, expect, vi, beforeEach } from 'vitest'

interface Query {
  table: string
  calls: [string, unknown[]][]
}
interface Reply {
  data: unknown
  error: { message: string; code?: string } | null
}

const h = vi.hoisted(() => ({
  log: [] as Query[],
  respond: (() => ({ data: [], error: null })) as (q: Query) => Reply,
}))

vi.mock('../supabase', () => {
  function from(table: string) {
    const q: Query = { table, calls: [] }
    h.log.push(q)
    const b: Record<string, unknown> = {}
    for (const m of ['select', 'eq', 'update']) {
      b[m] = (...args: unknown[]) => {
        q.calls.push([m, args])
        return b
      }
    }
    b.then = (resolve: (v: Reply) => unknown, reject?: (e: unknown) => unknown) =>
      Promise.resolve(h.respond(q)).then(resolve, reject)
    return b
  }
  return { supabase: { from } }
})

import { updateVatRate, type VatRate } from '../vat'
import { toUserMessage } from '../userMessages'

const STORED: VatRate = {
  restaurant_id: 'r1',
  vat_group: 1,
  rate_percent: 10,
  label: 'Mâncare',
  description: null,
  is_active: true,
  updated_at: '2026-12-01T10:00:00Z',
}

// PostgREST întoarce rândurile unui UPDATE DOAR cu `select` (return=representation).
const withSelect = (q: Query, rows: unknown[]): Reply => ({
  data: q.calls.some(([m]) => m === 'select') ? rows : null,
  error: null,
})

const argsOf = (q: Query, m: string): unknown[][] =>
  q.calls.filter(([name]) => name === m).map(([, args]) => args)

beforeEach(() => {
  h.log.length = 0
})

describe('updateVatRate', () => {
  it('VU1: scrie grupa și întoarce rândul STOCAT', async () => {
    h.respond = (q) => withSelect(q, [STORED])
    const saved = await updateVatRate('r1', 1, {
      rate_percent: 9.999,
      label: 'Mâncare',
      description: null,
    })
    expect(saved).toEqual(STORED)
    expect(h.log).toHaveLength(1)
    const q = h.log[0]!
    expect(q.table).toBe('vat_rates')
    expect(argsOf(q, 'update')[0]![0]).toMatchObject({
      rate_percent: 9.999,
      label: 'Mâncare',
      description: null,
    })
    expect(argsOf(q, 'eq')).toEqual([
      ['restaurant_id', 'r1'],
      ['vat_group', 1],
    ])
    expect(argsOf(q, 'select')).toEqual([['*']])
  })

  it('VU2: zero rânduri = refuz de drepturi; eroarea serverului urcă cu `code`', async () => {
    h.respond = (q) => withSelect(q, [])
    const denied = await updateVatRate('r1', 1, { rate_percent: 11 }).catch((e: unknown) => e)
    expect(denied).toBeInstanceOf(Error)
    expect(denied).toMatchObject({ code: '42501' })
    expect(toUserMessage(denied)).toBe('Nu ai drepturi pentru această acțiune.')

    h.respond = () => ({
      data: null,
      error: {
        message: 'new row for relation "vat_rates" violates check constraint',
        code: '23514',
      },
    })
    const refused = await updateVatRate('r1', 1, { rate_percent: 101 }).catch((e: unknown) => e)
    expect(refused).toBeInstanceOf(Error)
    expect(refused).toMatchObject({ code: '23514' })
  })
})

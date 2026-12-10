// useCategories.reorder — rollback, nu ordine pe jumătate (lotul C4d).
//
// O mutare ↑/↓ scrie DOUĂ rânduri, în paralel. Pe codul vechi, dacă o scriere
// trecea și cealaltă pica, baza rămânea cu două categorii pe aceeași poziție
// și lista se reîncărca exact așa.
//
//   CRB1  ambele scrieri trec → ordinea nouă rămâne, nicio readucere, nicio
//        reîncărcare (control pozitiv).
//   CRB2  una pică → rândul scris se readuce la poziția veche, lista locală
//        revine EXACT la ce era, eroarea ajunge la apelant, fără reîncărcare.
//        [PICĂ pe codul vechi: nicio scriere de readucere, iar lista vine din
//        reîncărcare — starea pe jumătate a serverului]
//   CRB3  și readucerea pică → abia atunci se reîncarcă ordinea reală.
//   CRB4  refuzul RLS tăcut (0 rânduri, fără eroare) contează ca eșec.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, waitFor, act } from '@testing-library/react'
import type { Category } from '../useData'

type Res = { data: unknown[] | null; error: { message: string; code?: string } | null }

const m = vi.hoisted(() => ({
  list: [] as unknown[],
  loads: 0,
  updates: [] as { id: string; display_order: number }[],
  // Răspunsul unei scrieri, după (id, poziția cerută).
  respond: ((id: string): Res => ({ data: [{ id }], error: null })) as (id: string, to: number) => Res,
}))

vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1' } }) }))
vi.mock('../../lib/founder', () => ({ getFounderView: () => null }))
vi.mock('../../lib/supabase', () => ({
  supabase: {
    from: () => ({
      select: () => ({
        eq: () => ({
          order: () => {
            m.loads += 1
            return Promise.resolve({ data: m.list, error: null })
          },
        }),
      }),
      update: (patch: { display_order: number }) => ({
        eq: (_col: string, id: string) => ({
          select: () => {
            m.updates.push({ id, display_order: patch.display_order })
            return Promise.resolve(m.respond(id, patch.display_order))
          },
        }),
      }),
    }),
  },
}))

import { useCategories } from '../useData'

const cat = (id: string, order: number): Category => ({
  id,
  restaurant_id: 'r1',
  name: id,
  emoji: '🍲',
  display_order: order,
  meta_text: null,
})
const A = cat('a', 0)
const B = cat('b', 1)
const C = cat('c', 2)
const ok = (id: string): Res => ({ data: [{ id }], error: null })

async function mounted() {
  m.list = [A, B, C]
  const h = renderHook(() => useCategories('r1'))
  await waitFor(() => expect(h.result.current.categories).toHaveLength(3))
  m.loads = 0
  m.updates = []
  return h
}
const ids = (cs: Category[]) => cs.map((c) => `${c.id}:${c.display_order}`)

beforeEach(() => {
  m.respond = (id: string) => ok(id)
})

describe('useCategories.reorder', () => {
  it('CRB1 ambele scrieri trec → ordinea nouă, fără readucere', async () => {
    const h = await mounted()
    let res: { error: unknown } = { error: 'x' }
    await act(async () => {
      res = await h.result.current.reorder([B, A, C])
    })
    expect(res.error).toBeNull()
    expect(ids(h.result.current.categories)).toEqual(['b:0', 'a:1', 'c:2'])
    expect(m.updates).toEqual([
      { id: 'b', display_order: 0 },
      { id: 'a', display_order: 1 },
    ])
    expect(m.loads).toBe(0)
  })

  it('CRB2 o scriere pică → cea reușită se readuce, lista revine exact', async () => {
    const h = await mounted()
    // „a” → 1 pică; „b” → 0 trece (și readucerea lui la 1 trece).
    m.respond = (id, to) =>
      id === 'a' && to === 1 ? { data: null, error: { message: 'net', code: '08006' } } : ok(id)
    // Ce ar arăta o reîncărcare: starea pe jumătate a serverului.
    m.list = [cat('b', 0), cat('a', 0), C]
    let res: { error: { message: string } | null } = { error: null }
    await act(async () => {
      res = await h.result.current.reorder([B, A, C])
    })
    expect(res.error?.message).toBe('net')
    expect(m.updates).toEqual([
      { id: 'b', display_order: 0 },
      { id: 'a', display_order: 1 },
      { id: 'b', display_order: 1 },
    ])
    expect(ids(h.result.current.categories)).toEqual(['a:0', 'b:1', 'c:2'])
    expect(m.loads).toBe(0)
  })

  it('CRB3 și readucerea pică → reîncarcă ordinea reală', async () => {
    const h = await mounted()
    m.respond = (id, to) =>
      (id === 'a' && to === 1) || (id === 'b' && to === 1)
        ? { data: null, error: { message: 'net' } }
        : ok(id)
    m.list = [cat('b', 0), cat('a', 0), C]
    await act(async () => {
      await h.result.current.reorder([B, A, C])
    })
    expect(m.loads).toBe(1)
    expect(ids(h.result.current.categories)).toEqual(['b:0', 'a:0', 'c:2'])
  })

  it('CRB4 refuzul tăcut (0 rânduri) e eșec și declanșează readucerea', async () => {
    const h = await mounted()
    m.respond = (id, to) => (id === 'b' && to === 0 ? { data: [], error: null } : ok(id))
    let res: { error: { code: string } | null } = { error: null }
    await act(async () => {
      res = await h.result.current.reorder([B, A, C])
    })
    expect(res.error?.code).toBe('42501')
    expect(m.updates[m.updates.length - 1]).toEqual({ id: 'a', display_order: 0 })
    expect(ids(h.result.current.categories)).toEqual(['a:0', 'b:1', 'c:2'])
  })
})

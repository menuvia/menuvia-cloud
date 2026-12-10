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
//   CRB5  o categorie NOUĂ și o redenumire ajunse în listă (reîncărcare) cât
//        reordonarea era în zbor supraviețuiesc rollback-ului: se readuc doar
//        pozițiile mutate, pe rândurile curente. [PICĂ: rollback-ul care
//        înlocuiește lista cu instantaneul de dinainte de apăsare — „d” dispare
//        și „c” revine la numele vechi]. Control pozitiv: pozițiile mutate
//        („a”, „b”) revin exact.
//   CRB6  readucerea pică DUPĂ comutarea pe alt restaurant → reîncărcarea
//        capturată a vechiului restaurant NU-i instalează categoriile sub cel
//        nou. [PICĂ: load() fără verificarea restaurantului activ]. Control
//        pozitiv: lista noului restaurant e încărcată înainte de eșec.
//   CRB7  poziții EGALE în date (import CSV / onboarding) → rollback-ul revine
//        la ordinea de dinainte de apăsare, departajată după indexul vechi.
//        [PICĂ: sortarea doar pe `display_order` lăsa ordinea încercată pe
//        ecran lângă eroare]
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, waitFor, act } from '@testing-library/react'
import type { Category } from '../useData'

type Res = { data: unknown[] | null; error: { message: string; code?: string } | null }

const m = vi.hoisted(() => ({
  list: [] as unknown[],
  // Liste per restaurant (CRB6); altfel se întoarce `list`.
  byRestaurant: {} as Record<string, unknown[]>,
  loads: 0,
  updates: [] as { id: string; display_order: number }[],
  // Răspunsul unei scrieri, după (id, poziția cerută).
  respond: ((id: string): Res => ({ data: [{ id }], error: null })) as (
    id: string,
    to: number,
  ) => Res | Promise<Res>,
}))

vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1' } }) }))
vi.mock('../../lib/founder', () => ({ getFounderView: () => null }))
vi.mock('../../lib/supabase', () => ({
  supabase: {
    from: () => ({
      select: () => ({
        eq: (_col: string, rid: string) => ({
          order: () => {
            m.loads += 1
            return Promise.resolve({ data: m.byRestaurant[rid] ?? m.list, error: null })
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
  m.byRestaurant = {}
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
  it('CRB5 rollback-ul păstrează categoriile noi și redenumirile', async () => {
    const h = await mounted()
    let fail: (v: Res) => void = () => undefined
    m.respond = (id, to) =>
      id === 'a' && to === 1
        ? new Promise<Res>((resolve) => {
            fail = resolve
          })
        : ok(id)
    let pending: Promise<{ error: unknown }> | null = null
    act(() => {
      pending = h.result.current.reorder([B, A, C])
    })
    // Cât „a” e în zbor: o categorie nouă („d”) și o redenumire („c” → „Ciorbe”)
    // ajung în listă prin reîncărcarea de după create/update.
    m.list = [cat('b', 0), cat('a', 0), { ...C, name: 'Ciorbe' }, cat('d', 3)]
    await act(async () => {
      await h.result.current.refetch()
    })
    let res: { error: { message: string } | null } = { error: null }
    await act(async () => {
      fail({ data: null, error: { message: 'net' } })
      res = await (pending as unknown as Promise<{ error: { message: string } | null }>)
    })
    expect(res.error?.message).toBe('net')
    expect(ids(h.result.current.categories)).toEqual(['a:0', 'b:1', 'c:2', 'd:3'])
    expect(h.result.current.categories.find((c) => c.id === 'c')?.name).toBe('Ciorbe')
  })

  it('CRB7 poziții EGALE → rollback-ul revine la ordinea de dinainte de apăsare', async () => {
    // Date reale: importul CSV / onboarding-ul pot lăsa două categorii pe
    // aceeași poziție. „z” (2) urcă peste „y” (2): doar „z” se scrie (2 → 1),
    // scrierea pică. Sortarea stabilă doar pe `display_order` păstra ordinea
    // ÎNCERCATĂ (x, z, y) lângă mesajul de eroare.
    m.list = [cat('x', 0), cat('y', 2), cat('z', 2)]
    const h = renderHook(() => useCategories('r1'))
    await waitFor(() => expect(h.result.current.categories).toHaveLength(3))
    m.updates = []
    m.respond = (id) => (id === 'z' ? { data: null, error: { message: 'net' } } : ok(id))
    const [X, Y, Z] = h.result.current.categories
    let res: { error: { message: string } | null } = { error: null }
    await act(async () => {
      res = await h.result.current.reorder([X, Z, Y])
    })
    expect(res.error?.message).toBe('net')
    expect(m.updates).toEqual([{ id: 'z', display_order: 1 }])
    expect(h.result.current.categories.map((c) => c.id)).toEqual(['x', 'y', 'z'])
  })

  it('CRB6 readucerea eșuată după comutare nu instalează categoriile vechi', async () => {
    m.list = [A, B, C]
    m.byRestaurant = { r2: [cat('z', 0)] }
    const h = renderHook(({ rid }: { rid: string }) => useCategories(rid), {
      initialProps: { rid: 'r1' },
    })
    await waitFor(() => expect(h.result.current.categories).toHaveLength(3))
    let fail: (v: Res) => void = () => undefined
    m.respond = (id, to) =>
      id === 'a' && to === 1
        ? new Promise<Res>((resolve) => {
            fail = resolve
          })
        : id === 'b' && to === 1
          ? { data: null, error: { message: 'net' } }
          : ok(id)
    let pending: Promise<{ error: unknown }> | null = null
    act(() => {
      pending = h.result.current.reorder([B, A, C])
    })
    h.rerender({ rid: 'r2' })
    await waitFor(() => expect(ids(h.result.current.categories)).toEqual(['z:0']))
    await act(async () => {
      fail({ data: null, error: { message: 'net' } })
      await (pending as unknown as Promise<unknown>)
    })
    expect(ids(h.result.current.categories)).toEqual(['z:0'])
  })
})

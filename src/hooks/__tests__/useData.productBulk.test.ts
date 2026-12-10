// useProducts — acțiunile în LOT (lotul C4e): activează/dezactivează, mută,
// șterge. Aceleași căi RLS ca acțiunile pe un singur produs (tabela
// `products`, politica „products: admin write”), un UPDATE/DELETE per bucată.
//
//   BKH1  control pozitiv: activarea a 2 produse = O singură cerere, filtrată pe
//        restaurant ȘI pe id-uri, rezultat {done:2, error:null}, lista se
//        reîncarcă o dată. [PICĂ: N cereri, câte una per produs]
//   BKH2  250 de id-uri → 3 bucăți (100/100/50), în ordine, fără pierderi.
//        [PICĂ: un singur `id=in.(…)` de 250 de uuid-uri în URL]
//   BKH3  eroarea serverului pe a doua bucată OPREȘTE lotul (a treia nu mai
//        pleacă), `done` = ce a confirmat prima, eroarea ajunge la apelant, iar
//        lista se reîncarcă (arată exact ce s-a aplicat).
//        [PICĂ: lotul continuă după eroare / eroarea înghițită]
//   BKH4  refuzul RLS tăcut (200, mai puține rânduri) = eroare 42501, nu „gata”.
//        [PICĂ: rezultatul fără comparația cerut/scris]
//   BKH5  mutarea scrie `category_id`, ștergerea e DELETE pe aceleași filtre —
//        niciuna nu atinge alt tabel (suprafața partenerului, mig 286).
//   BKH6  lot pornit în restaurantul A, comutare pe B ÎNAINTE ca scrierea să se
//        termine: la final lista rămâne a lui B, iar `done` rămâne al lotului
//        original. [PICĂ: load() fără verificarea restaurantului activ — cel
//        capturat al lui A ia o secvență mai nouă și instalează produsele lui
//        A sub B]. Control pozitiv: înainte de rezolvare, B și-a încărcat
//        lista (comutarea chiar a avut loc).
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, waitFor, act } from '@testing-library/react'

type Res = { data: unknown[] | null; error: { message: string; code?: string } | null }
type Call = {
  table: string
  op: 'update' | 'delete'
  patch: unknown
  filters: [string, unknown][]
  ids: string[]
}

const m = vi.hoisted(() => ({
  loads: 0,
  // Lista întoarsă de load(), după restaurant (implicit goală).
  byRestaurant: {} as Record<string, unknown[]>,
  calls: [] as Call[],
  // Răspunsul unei scrieri, după indexul bucății (0, 1, …).
  respond: ((_i: number, ids: string[]): Res => ({
    data: ids.map((id) => ({ id })),
    error: null,
  })) as (i: number, ids: string[]) => Res | Promise<Res>,
}))

vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1' } }) }))
vi.mock('../../lib/founder', () => ({ getFounderView: () => null }))
vi.mock('../../lib/supabase', () => {
  const writer = (table: string, op: Call['op'], patch: unknown) => {
    const call: Call = { table, op, patch, filters: [], ids: [] }
    const b = {
      eq: (col: string, v: unknown) => {
        call.filters.push([col, v])
        return b
      },
      in: (col: string, ids: string[]) => {
        call.filters.push([col, 'in'])
        call.ids = ids
        return b
      },
      select: () => {
        const i = m.calls.length
        m.calls.push(call)
        return Promise.resolve(m.respond(i, call.ids))
      },
    }
    return b
  }
  const makeLoader = () => {
    let rid = ''
    const loader = {
      eq: (_col: string, v: string) => {
        rid = v
        return loader
      },
      order: () => loader,
      then: (resolve: (v: Res) => unknown) => {
        m.loads += 1
        return Promise.resolve({ data: m.byRestaurant[rid] ?? [], error: null }).then(resolve)
      },
    }
    return loader
  }
  return {
    supabase: {
      from: (table: string) => ({
        select: () => makeLoader(),
        update: (patch: unknown) => writer(table, 'update', patch),
        delete: () => writer(table, 'delete', null),
      }),
    },
  }
})

import { useProducts } from '../useData'

async function mounted() {
  const h = renderHook(() => useProducts('r1'))
  await waitFor(() => expect(h.result.current.loading).toBe(false))
  m.loads = 0
  m.calls = []
  return h
}
const ok = (_i: number, ids: string[]): Res => ({ data: ids.map((id) => ({ id })), error: null })

beforeEach(() => {
  m.respond = ok
  m.byRestaurant = {}
})

describe('useProducts — acțiuni în lot', () => {
  it('BKH1 o cerere pe lot, filtrată pe restaurant și id-uri', async () => {
    const h = await mounted()
    let r: Awaited<ReturnType<typeof h.result.current.bulkSetActive>> | null = null
    await act(async () => {
      r = await h.result.current.bulkSetActive(['a', 'b'], true)
    })
    expect(r).toEqual({ done: 2, requested: 2, error: null })
    expect(m.calls).toHaveLength(1)
    expect(m.calls[0]).toMatchObject({
      table: 'products',
      op: 'update',
      patch: { is_active: true },
      filters: [
        ['restaurant_id', 'r1'],
        ['id', 'in'],
      ],
      ids: ['a', 'b'],
    })
    expect(m.loads).toBe(1)
  })

  it('BKH2 250 de id-uri → 3 bucăți, în ordine', async () => {
    const h = await mounted()
    const ids = Array.from({ length: 250 }, (_, i) => `p${i}`)
    let r: { done: number } = { done: 0 }
    await act(async () => {
      r = await h.result.current.bulkSetActive(ids, false)
    })
    expect(m.calls.map((c) => c.ids.length)).toEqual([100, 100, 50])
    expect(m.calls.flatMap((c) => c.ids)).toEqual(ids)
    expect(r.done).toBe(250)
  })

  it('BKH3 eroarea pe a doua bucată oprește lotul', async () => {
    const h = await mounted()
    m.respond = (i, chunk) =>
      i === 1 ? { data: null, error: { message: 'boom', code: 'P0001' } } : ok(i, chunk)
    const ids = Array.from({ length: 250 }, (_, i) => `p${i}`)
    let r: { done: number; requested: number; error: { message: string; code: string } | null } = {
      done: -1,
      requested: -1,
      error: null,
    }
    await act(async () => {
      r = await h.result.current.bulkRemove(ids)
    })
    expect(m.calls).toHaveLength(2)
    expect(r).toEqual({ done: 100, requested: 250, error: { message: 'boom', code: 'P0001' } })
    expect(m.loads).toBe(1)
  })

  it('BKH4 refuzul tăcut (mai puține rânduri) e eroare 42501', async () => {
    const h = await mounted()
    m.respond = () => ({ data: [{ id: 'a' }], error: null })
    let r: { done: number; error: { code: string } | null } = { done: -1, error: null }
    await act(async () => {
      r = await h.result.current.bulkSetActive(['a', 'b'], true)
    })
    expect(r.done).toBe(1)
    expect(r.error?.code).toBe('42501')
  })

  it('BKH5 mutarea scrie category_id, ștergerea e DELETE — doar pe products', async () => {
    const h = await mounted()
    await act(async () => {
      await h.result.current.bulkMove(['a'], 'cat-2')
      await h.result.current.bulkRemove(['b'])
    })
    expect(m.calls.map((c) => [c.table, c.op, c.patch])).toEqual([
      ['products', 'update', { category_id: 'cat-2' }],
      ['products', 'delete', null],
    ])
    expect(m.calls[1].filters).toEqual([
      ['restaurant_id', 'r1'],
      ['id', 'in'],
    ])
  })
  it('BKH6 lotul terminat după comutarea pe alt restaurant nu-i suprascrie lista', async () => {
    m.byRestaurant = { r1: [{ id: 'pa', display_order: 0 }], r2: [{ id: 'pb', display_order: 0 }] }
    const h = renderHook(({ rid }: { rid: string }) => useProducts(rid), {
      initialProps: { rid: 'r1' },
    })
    await waitFor(() => expect(h.result.current.products.map((p) => p.id)).toEqual(['pa']))
    let release: (v: Res) => void = () => undefined
    m.respond = () =>
      new Promise<Res>((resolve) => {
        release = resolve
      })
    let pending: ReturnType<typeof h.result.current.bulkSetActive> | null = null
    act(() => {
      pending = h.result.current.bulkSetActive(['pa'], false)
    })
    h.rerender({ rid: 'r2' })
    await waitFor(() => expect(h.result.current.products.map((p) => p.id)).toEqual(['pb']))
    let r: { done: number; error: unknown } = { done: -1, error: 'x' }
    await act(async () => {
      release({ data: [{ id: 'pa' }], error: null })
      r = await (pending as unknown as Promise<{ done: number; error: unknown }>)
    })
    expect(r).toMatchObject({ done: 1, error: null })
    expect(h.result.current.products.map((p) => p.id)).toEqual(['pb'])
  })
})

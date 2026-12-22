// Mese & QR — dezactivarea / ștergerea unei mese cu comenzi DESCHISE (lotul C2c).
//   C2cT1  dialogul de ștergere numără comenzile deschise ale mesei („Atenție:
//          masa are 2 comenzi deschise…”) și interogarea exclude stările
//          terminale (paid/cancelled/closed). Mutația care pică: dialogul de
//          dinainte, fără numărare (textul „nu sunt afectate”).
//   C2cT2  control pozitiv: zero comenzi deschise → niciun avertisment, iar
//          ștergerea merge ca înainte.
//   C2cT3  numărarea picată NU e „zero”: dialogul spune că nu s-a putut
//          verifica. Mutația care pică: `null` tratat ca 0.
//   C2cT4  „Dezactivează” pe o masă cu 3 comenzi deschise cere confirmare cu
//          numărul; refuzul NU scrie nimic. Mutația care pică: toggle-ul de
//          dinainte (UPDATE direct, fără întrebare).
//   C2cT5  control pozitiv: fără comenzi deschise dezactivarea nu întreabă și
//          scrie `is_active: false`.
//   C2cT6  o masă cu plăți online încasate / în curs: dialogul spune câte are,
//          că nu poate fi ștearsă (serverul refuză din mig 336; înainte cascada
//          084 → 203 le scotea din registru) și trimite spre dezactivare;
//          numărarea e scopată pe restaurant, pe masă (prin
//          sesiune) și pe processing/succeeded. Mutația care pică: dialogul
//          fără numărarea plăților (doar comenzile deschise).
//   C2cT7  numărarea plăților picată NU e „zero”: dialogul spune că nu s-a
//          putut verifica. Mutația care pică: `null` tratat ca 0. Controlul
//          pozitiv e C2cT2 (zero plăți → niciun avertisment).
//   C2cT8  dialog închis și redeschis pe ACEEAȘI masă: răspunsurile („zero”)
//          din prima deschidere, sosite târziu, NU activează ștergerea cât
//          numărarea nouă e în curs (recenzie CodeRabbit pe #419). Mutația care
//          pică: garda pe id-ul mesei (`delReqRef.current === id`) în loc de
//          generația deschiderii. Control pozitiv: răspunsurile deschiderii
//          curente activează butonul.
//   C2cT9  vizită de fondator (membership sintetic): plățile restaurantului se
//          văd prin `is_admin`, sesiunile lor NU (`table_sessions: staff
//          select` cere rând real în memberships) → numărarea pe masă dă 0
//          fals; acum dialogul spune că nu s-a putut verifica. Mutația care
//          pică: numărarea doar cu `!inner` (fără comparația totalului cu
//          plățile cu sesiune vizibilă). Control pozitiv: C2cT2 (toate egale cu
//          0) și C2cT6 (totaluri egale, 2 pe masă → avertisment cu numărul).
//   C2cT10 „Șterge” pe o masă cu comenzi deschise / plăți online DEJA numărate
//          nu trimite DELETE-ul (pe o bază fără mig 336 serverul nu refuză, iar
//          cascada ar șterge plățile despre care dialogul spune că rămân), ci
//          oferă dezactivarea, cu blocanții numiți. Mutația care pică:
//          `handleDelete` fără garda pe numărători („Masă ștearsă”). Control
//          pozitiv: C2cT2 (zero peste tot → ștergerea pleacă).
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Restaurant } from '../../hooks/useData'

const h = vi.hoisted(() => ({
  openCount: 0 as number | null,
  countError: null as { message: string } | null,
  payCount: 0 as number | null,
  // Totalul plăților din registru ale restaurantului (fără join) și cele cu
  // sesiune vizibilă; `undefined` = egal cu `payCount` (cazul obișnuit).
  payTotal: undefined as number | undefined,
  payVisible: undefined as number | undefined,
  payError: null as { message: string } | null,
  // Când e array, numărările rămân în aer; rezolvatorii se adună aici.
  deferOrders: null as Array<(v: { count: number | null; error: null }) => void> | null,
  deferPays: null as Array<(v: { count: number | null; error: null }) => void> | null,
  payFilters: [] as Array<[string, string, string]>,
  orderFilters: [] as Array<[string, string, string]>,
  updates: [] as Array<Record<string, unknown>>,
  deletes: 0,
  confirm: vi.fn<(opts: { title: string; description?: string }) => Promise<boolean>>(() =>
    Promise.resolve(false),
  ),
}))

vi.mock('../../hooks/useFeatures', () => ({
  useFeatures: () => ({ features: null, loading: false, has: () => false, limit: () => null }),
}))
vi.mock('qrcode', () => ({
  default: { toDataURL: () => Promise.resolve('data:image/png;base64,x') },
}))
vi.mock('../ui/confirm', () => ({ confirm: h.confirm }))
vi.mock('../../lib/supabase', () => {
  const tableRow = {
    id: 't1',
    restaurant_id: 'r1',
    name: 'Masa 1',
    slug: 'masa-1',
    seats: 4,
    zone: null,
    is_active: true,
    created_at: '2026-10-01T10:00:00Z',
    updated_at: '2026-10-01T10:00:00Z',
  }
  const tokenRow = {
    id: 'tk1',
    restaurant_id: 'r1',
    table_id: 't1',
    token: 'abc123',
    is_active: true,
    created_at: '2026-10-01T10:00:00Z',
  }
  return {
    supabase: {
      from: (table: string) => {
        if (table === 'tables')
          return {
            select: () => ({
              eq: () => {
                const res = { data: [tableRow], error: null }
                return {
                  order: () => Promise.resolve(res),
                  then: (ok: (v: unknown) => unknown, ko?: (e: unknown) => unknown) =>
                    Promise.resolve(res).then(ok, ko),
                }
              },
            }),
            update: (patch: Record<string, unknown>) => ({
              eq: () => {
                h.updates.push(patch)
                return Promise.resolve({ error: null })
              },
            }),
            delete: () => ({
              eq: () => ({
                select: () => {
                  h.deletes += 1
                  return Promise.resolve({ data: [{ id: 't1' }], error: null })
                },
              }),
            }),
          }
        if (table === 'qr_tokens')
          return {
            select: () => ({
              in: () => ({ eq: () => Promise.resolve({ data: [tokenRow], error: null }) }),
            }),
          }
        if (table === 'orders') {
          // select('id', {count, head}).eq(restaurant).eq(table).not('status','in',…)
          const c = {
            select: () => c,
            eq: (col: string, v: string) => {
              h.orderFilters.push(['eq', col, v])
              return c
            },
            not: (col: string, op: string, v: string) => {
              h.orderFilters.push(['not', col, `${op} ${v}`])
              const defer = h.deferOrders
              if (defer) return new Promise((ok) => defer.push(ok))
              return Promise.resolve({ count: h.openCount, error: h.countError })
            },
          }
          return c
        }
        if (table === 'table_payments') {
          // Trei numărări: totalul (fără join), cele cu sesiune vizibilă
          // (`!inner`, fără masă) și cele de pe masă (`!inner` + masă).
          let cols = ''
          let onTable = false
          const c = {
            select: (sel: string) => {
              cols = sel
              h.payFilters.push(['select', sel, ''])
              return c
            },
            eq: (col: string, v: string) => {
              if (col === 'table_sessions.table_id') onTable = true
              h.payFilters.push(['eq', col, v])
              return c
            },
            in: (col: string, v: string[]) => {
              h.payFilters.push(['in', col, v.join(',')])
              const defer = h.deferPays
              if (defer) return new Promise((ok) => defer.push(ok))
              const count = onTable
                ? h.payCount
                : !cols.includes('!inner')
                  ? (h.payTotal ?? h.payCount)
                  : (h.payVisible ?? h.payTotal ?? h.payCount)
              return Promise.resolve({ count, error: h.payError })
            },
          }
          return c
        }
        throw new Error('tabelă neașteptată: ' + table)
      },
      rpc: () => Promise.resolve({ data: null, error: null }),
    },
  }
})

import TablesManager from '../TablesManager'

const restaurant = {
  id: 'r1',
  name: 'La Bella',
  slug: 'la-bella',
  primary_color: '#C8963C',
  pickup_settings: null,
} as unknown as Restaurant

beforeEach(() => {
  h.openCount = 0
  h.countError = null
  h.orderFilters = []
  h.payCount = 0
  h.payTotal = undefined
  h.payVisible = undefined
  h.payError = null
  h.deferOrders = null
  h.deferPays = null
  h.payFilters = []
  h.updates = []
  h.deletes = 0
  h.confirm.mockReset()
  h.confirm.mockImplementation(() => Promise.resolve(false))
})

async function openDelete() {
  const user = userEvent.setup()
  render(<TablesManager restaurant={restaurant} canRotateQr />)
  await user.click(await screen.findByRole('button', { name: 'Șterge masă' }))
  return user
}

describe('Mese & QR — ștergerea unei mese cu comenzi deschise', () => {
  it('C2cT1: dialogul numără comenzile deschise (fără cele terminale)', async () => {
    h.openCount = 2
    await openDelete()
    expect(
      await screen.findByText(/Atenție: masa are 2 comenzi deschise/),
    ).toBeInTheDocument()
    expect(h.orderFilters).toContainEqual(['eq', 'table_id', 't1'])
    expect(h.orderFilters).toContainEqual(['eq', 'restaurant_id', 'r1'])
    expect(h.orderFilters).toContainEqual(['not', 'status', 'in (paid,cancelled,closed)'])
    expect(screen.queryByText(/nu sunt afectate/)).not.toBeInTheDocument()
  })

  it('C2cT2: control — zero comenzi deschise, fără avertisment, ștergerea merge', async () => {
    h.openCount = 0
    const user = await openDelete()
    const del = screen.getByRole('button', { name: 'Șterge' })
    await waitFor(() => expect(del).toBeEnabled())
    expect(screen.queryByText(/comenzi deschise/)).not.toBeInTheDocument()
    expect(screen.queryByText(/Nu am putut verifica/)).not.toBeInTheDocument()
    await user.click(del)
    expect(await screen.findByText('Masă ștearsă')).toBeInTheDocument()
    expect(h.deletes).toBe(1)
  })

  it('C2cT3: numărarea picată nu e „zero” — dialogul spune că nu s-a putut verifica', async () => {
    h.openCount = null
    h.countError = { message: 'network' }
    await openDelete()
    expect(
      await screen.findByText('Nu am putut verifica dacă masa are comenzi deschise.'),
    ).toBeInTheDocument()
  })
})

describe('Mese & QR — ștergerea unei mese cu plăți online', () => {
  it('C2cT6: dialogul numără plățile online care fac masa de neșters', async () => {
    h.payCount = 2
    await openDelete()
    expect(
      await screen.findByText(/Masa are 2 plăți online înregistrate, deci nu poate fi ștearsă/),
    ).toBeInTheDocument()
    expect(screen.getByText(/Dezactivează masa în loc s-o ștergi/)).toBeInTheDocument()
    expect(h.payFilters).toContainEqual(['select', 'id, table_sessions!inner(table_id)', ''])
    expect(h.payFilters).toContainEqual(['eq', 'restaurant_id', 'r1'])
    expect(h.payFilters).toContainEqual(['eq', 'table_sessions.table_id', 't1'])
    expect(h.payFilters).toContainEqual(['in', 'status', 'processing,succeeded'])
  })

  it('C2cT9: fondator — plăți fără sesiune vizibilă → necunoscut, nu „zero”', async () => {
    // 3 plăți în registru, toate pe sesiuni pe care RLS-ul nu i le arată.
    h.payTotal = 3
    h.payVisible = 0
    h.payCount = 0
    await openDelete()
    expect(
      await screen.findByText(/Nu am putut verifica dacă masa are plăți online/),
    ).toBeInTheDocument()
    expect(h.payFilters).toContainEqual(['select', 'id', ''])
    expect(h.payFilters).toContainEqual(['select', 'id, table_sessions!inner(id)', ''])
  })

  it('C2cT7: numărarea plăților picată nu e „zero”', async () => {
    h.payCount = null
    h.payError = { message: 'network' }
    await openDelete()
    expect(
      await screen.findByText(/Nu am putut verifica dacă masa are plăți online/),
    ).toBeInTheDocument()
  })
})

describe('Mese & QR — „Șterge” pe o masă știută folosită', () => {
  it.each([
    ['comenzi deschise', 2, 0, 'comenzi deschise'],
    ['plăți online', 0, 2, 'plăți online (în curs sau încasate)'],
    ['amândouă', 1, 1, 'comenzi deschise, plăți online (în curs sau încasate)'],
  ])('C2cT10: %s → fără DELETE, se oferă dezactivarea', async (_name, orders, pays, list) => {
    h.openCount = orders
    h.payCount = pays
    const user = await openDelete()
    const del = screen.getByRole('button', { name: 'Șterge' })
    await waitFor(() => expect(del).toBeEnabled())
    await user.click(del)
    await waitFor(() => expect(h.confirm).toHaveBeenCalledTimes(1))
    const opts = h.confirm.mock.calls[0]![0]
    expect(opts.title).toBe('Masa „Masa 1” e folosită acum')
    expect(opts.description).toContain(`Nu poate fi ștearsă cât timp are: ${list}.`)
    expect(h.deletes).toBe(0)
    expect(h.updates).toEqual([])
    expect(screen.queryByText('Masă ștearsă')).not.toBeInTheDocument()
  })
})

describe('Mese & QR — dialogul redeschis pe aceeași masă', () => {
  it('C2cT8: răspunsurile vechi nu activează ștergerea; cele curente da', async () => {
    const orders: Array<(v: { count: number | null; error: null }) => void> = []
    const pays: Array<(v: { count: number | null; error: null }) => void> = []
    h.deferOrders = orders
    h.deferPays = pays
    const user = await openDelete()
    // Prima deschidere: 1 numărare de comenzi + 3 de plăți, toate în aer.
    await waitFor(() => expect(orders).toHaveLength(1))
    await user.click(screen.getByRole('button', { name: 'Anulează' }))
    await user.click(await screen.findByRole('button', { name: 'Șterge masă' }))
    await waitFor(() => expect(orders).toHaveLength(2))
    await waitFor(() => expect(pays).toHaveLength(6))
    // Sosesc răspunsurile PRIMEI deschideri: zero peste tot.
    await act(async () => {
      orders[0]!({ count: 0, error: null })
      for (const ok of pays.slice(0, 3)) ok({ count: 0, error: null })
    })
    const del = screen.getByRole('button', { name: 'Șterge' })
    expect(del).toBeDisabled()
    // Control pozitiv: răspunsurile deschiderii curente activează butonul.
    await act(async () => {
      orders[1]!({ count: 0, error: null })
      for (const ok of pays.slice(3)) ok({ count: 0, error: null })
    })
    await waitFor(() => expect(del).toBeEnabled())
  })
})

describe('Mese & QR — dezactivarea unei mese cu comenzi deschise', () => {
  it('C2cT4: cere confirmare cu numărul; refuzul nu scrie nimic', async () => {
    h.openCount = 3
    const user = userEvent.setup()
    render(<TablesManager restaurant={restaurant} canRotateQr />)
    await user.click(await screen.findByRole('button', { name: 'Dezactivează masă' }))
    await waitFor(() => expect(h.confirm).toHaveBeenCalledTimes(1))
    const opts = h.confirm.mock.calls[0]![0]
    expect(opts.title).toBe('Dezactivezi Masa 1?')
    expect(opts.description).toMatch(/Masa are 3 comenzi deschise/)
    expect(h.updates).toEqual([])
  })

  it('C2cT5: control — fără comenzi deschise nu întreabă și dezactivează', async () => {
    h.openCount = 0
    const user = userEvent.setup()
    render(<TablesManager restaurant={restaurant} canRotateQr />)
    await user.click(await screen.findByRole('button', { name: 'Dezactivează masă' }))
    await waitFor(() => expect(h.updates).toEqual([{ is_active: false }]))
    expect(h.confirm).not.toHaveBeenCalled()
  })
})

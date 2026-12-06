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
//   C2cT6  ștergerea unei mese cu plăți online încasate / în curs spune câte
//          rânduri pierde registrul (cascada 084 → 203) și trimite spre
//          dezactivare; numărarea e scopată pe restaurant, pe masă (prin
//          sesiune) și pe processing/succeeded. Mutația care pică: dialogul
//          fără numărarea plăților (doar comenzile deschise).
//   C2cT7  numărarea plăților picată NU e „zero”: dialogul spune că nu s-a
//          putut verifica. Mutația care pică: `null` tratat ca 0. Controlul
//          pozitiv e C2cT2 (zero plăți → niciun avertisment).
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Restaurant } from '../../hooks/useData'

const h = vi.hoisted(() => ({
  openCount: 0 as number | null,
  countError: null as { message: string } | null,
  payCount: 0 as number | null,
  payError: null as { message: string } | null,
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
              return Promise.resolve({ count: h.openCount, error: h.countError })
            },
          }
          return c
        }
        if (table === 'table_payments') {
          // select('id, table_sessions!inner(table_id)', {count, head})
          //   .eq(restaurant).eq(sesiune.masă).in('status', […])
          const c = {
            select: (cols: string) => {
              h.payFilters.push(['select', cols, ''])
              return c
            },
            eq: (col: string, v: string) => {
              h.payFilters.push(['eq', col, v])
              return c
            },
            in: (col: string, v: string[]) => {
              h.payFilters.push(['in', col, v.join(',')])
              return Promise.resolve({ count: h.payCount, error: h.payError })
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
  h.payError = null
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
  it('C2cT6: dialogul numără plățile online pe care ștergerea le-ar pierde', async () => {
    h.payCount = 2
    await openDelete()
    expect(
      await screen.findByText(/Masa are 2 plăți online înregistrate\. Ștergerea le elimină/),
    ).toBeInTheDocument()
    expect(screen.getByText(/Dezactivează masa în loc s-o ștergi/)).toBeInTheDocument()
    expect(h.payFilters).toContainEqual(['select', 'id, table_sessions!inner(table_id)', ''])
    expect(h.payFilters).toContainEqual(['eq', 'restaurant_id', 'r1'])
    expect(h.payFilters).toContainEqual(['eq', 'table_sessions.table_id', 't1'])
    expect(h.payFilters).toContainEqual(['in', 'status', 'processing,succeeded'])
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

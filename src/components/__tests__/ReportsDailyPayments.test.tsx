// Vânzări: defalcarea pe metodă citește RPC-ul sargabil din mig 268 (lotul
// C6b), nu view-ul (care agregă tot istoricul restaurantului înainte să taie
// fereastra). Mock-urile oglindesc ReportsTabPlan.test.tsx.
//   C6BD5  Planul 3: `get_daily_payments_by_method` cu intervalul perioadei
//          („Azi” = aceeași zi pe ambele capete) și NICIO citire a view-ului.
//          Mutația care pică: ReportsTab readus pe `from('v_daily_payments_by_method')`.
//   C6BD6  control pe regula de aur: Planul 2 nu cere deloc defalcarea pe bani
//          (nici RPC, nici view). Mutația care pică: cererea făcută și fără
//          `fiscalReports`.
//   C6BR1  recenzie CodeRabbit pe #420: o eroare a RPC-ului care NU e „lipsește”
//          (rețea, 503) ajunge în calea de eroare + „Reîncearcă”, nu în
//          bucketarea veche pe enum (care ar arăta un split ca „Alte metode”,
//          tăcut). Mutația care pică: `try { … } catch { return null }` readus în
//          jurul cererii din ReportsTab.
//   C6BR2  control pozitiv al lui C6BR1: când LIPSESC CONFIRMAT ambele surse
//          (PGRST202 pe RPC + PGRST205 pe view), raportul se randează pe
//          bucketarea veche, fără ecran de eroare. Mutația care pică: fallback-ul
//          șters (eroarea urcă și pe bază dinaintea mig 267).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen } from '@testing-library/react'

const { calls, errors } = vi.hoisted(() => ({
  calls: [] as { kind: 'rpc' | 'from'; name: string; args?: unknown }[],
  errors: {} as Record<string, { message: string; code: string }>,
}))

vi.mock('../../lib/supabase', () => {
  const ROWS: Record<string, unknown[]> = {
    orders: [
      {
        id: 'o1',
        source: 'qr',
        status: 'paid',
        total: 30,
        paid_amount: 30,
        payment_method: 'cash',
        created_at: new Date().toISOString(),
        paid_at: new Date().toISOString(),
      },
    ],
    order_items: [{ product_name_snapshot: 'Supă de roșii', quantity: 2, unit_price_snapshot: 15, product_id: 'p1' }],
    products: [{ id: 'p1', emoji: '🍅' }],
    // Top produse + bon mediu din sursa unică (mig 338, lotul C6c).
    get_top_products: [
      { product_id: 'p1', product_name: 'Supă de roșii', emoji: '🍅', quantity: 2, order_count: 1, revenue: 30 },
    ],
    get_average_ticket: [{ paid_orders: 1, revenue: 30, avg_ticket: 30 }],
    get_daily_payments_by_method: [
      { day: '2026-11-15', cash_revenue: 30, card_revenue: 0, voucher_revenue: 0, online_revenue: 0, other_revenue: 0, total_revenue: 30 },
    ],
  }
  function chain(name: string) {
    const b: Record<string, unknown> = {}
    for (const m of ['select', 'eq', 'neq', 'gte', 'lte', 'order', 'range', 'in']) b[m] = vi.fn(() => b)
    b.then = (ok: (v: unknown) => unknown, ko?: (e: unknown) => unknown) =>
      Promise.resolve(
        errors[name] ? { data: null, error: errors[name] } : { data: ROWS[name] ?? [], error: null },
      ).then(ok, ko)
    return b
  }
  return {
    supabase: {
      from: vi.fn((t: string) => {
        calls.push({ kind: 'from', name: t })
        return chain(t)
      }),
      rpc: vi.fn((fn: string, args: unknown) => {
        calls.push({ kind: 'rpc', name: fn, args })
        return chain(fn)
      }),
    },
  }
})
vi.mock('../../lib/reports', async (importOriginal) => ({
  ...((await importOriginal()) as typeof import('../../lib/reports')),
  fetchWaiterSales: async () => [],
  fetchHourlySales: async () => [],
  fetchCategorySales: async () => [],
  downloadCsv: vi.fn(),
}))
vi.mock('../../lib/pdf', () => ({ patchPdfDiacritics: vi.fn() }))
vi.mock('recharts', () => {
  const Box = () => null
  return {
    BarChart: Box,
    Bar: Box,
    XAxis: Box,
    YAxis: Box,
    Tooltip: Box,
    ResponsiveContainer: Box,
    CartesianGrid: Box,
    Cell: Box,
  }
})

import ReportsTab from '../ReportsTab'

beforeEach(() => {
  calls.length = 0
  for (const k of Object.keys(errors)) delete errors[k]
  vi.useFakeTimers({ toFake: ['Date'] })
  // 15 nov 10:00 ora României.
  vi.setSystemTime(new Date('2026-11-15T08:00:00Z'))
})
afterEach(() => {
  vi.useRealTimers()
})

describe('ReportsTab — defalcarea pe metodă prin RPC', () => {
  it('C6BD5: Planul 3 cere RPC-ul pe intervalul perioadei, fără view', async () => {
    render(<ReportsTab restaurantId="r1" fiscalReports />)
    expect(await screen.findByText('Supă de roșii')).toBeInTheDocument()
    const rpc = calls.filter((c) => c.kind === 'rpc' && c.name === 'get_daily_payments_by_method')
    expect(rpc).toHaveLength(1)
    expect(rpc[0]?.args).toEqual({ p_restaurant_id: 'r1', p_from: '2026-11-15', p_to: '2026-11-15' })
    expect(calls.some((c) => c.kind === 'from' && c.name === 'v_daily_payments_by_method')).toBe(false)
  })

  it('C6BD6: Planul 2 nu cere defalcarea pe bani', async () => {
    render(<ReportsTab restaurantId="r1" fiscalReports={false} />)
    expect(await screen.findByText('Supă de roșii')).toBeInTheDocument()
    expect(calls.some((c) => c.name === 'get_daily_payments_by_method')).toBe(false)
    expect(calls.some((c) => c.name === 'v_daily_payments_by_method')).toBe(false)
    // Control: tab-ul chiar a citit comenzile (testul nu e vacuu).
    expect(calls.some((c) => c.kind === 'from' && c.name === 'orders')).toBe(true)
  })

  it('C6BR1: eroare reală pe RPC → ecranul de eroare, nu bucketarea veche', async () => {
    errors.get_daily_payments_by_method = { message: 'upstream timeout', code: '503' }
    render(<ReportsTab restaurantId="r1" fiscalReports />)
    expect(await screen.findByRole('button', { name: /Reîncearcă/ })).toBeInTheDocument()
    expect(screen.queryByText('Supă de roșii')).not.toBeInTheDocument()
    // Fără a doua cerere pe view: eroarea nu e „funcția lipsește”.
    expect(calls.some((c) => c.kind === 'from' && c.name === 'v_daily_payments_by_method')).toBe(false)
  })

  it('C6BR2: ambele surse lipsesc confirmat → raportul pe bucketarea veche', async () => {
    errors.get_daily_payments_by_method = { message: 'Could not find the function', code: 'PGRST202' }
    errors.v_daily_payments_by_method = { message: 'Could not find the table', code: 'PGRST205' }
    render(<ReportsTab restaurantId="r1" fiscalReports />)
    expect(await screen.findByText('Supă de roșii')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Reîncearcă/ })).not.toBeInTheDocument()
    expect(calls.some((c) => c.kind === 'from' && c.name === 'v_daily_payments_by_method')).toBe(true)
  })
})

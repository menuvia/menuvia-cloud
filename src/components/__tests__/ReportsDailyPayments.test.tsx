// Vânzări: defalcarea pe metodă citește RPC-ul sargabil din mig 268 (lotul
// C6b), nu view-ul (care agregă tot istoricul restaurantului înainte să taie
// fereastra). Mock-urile oglindesc ReportsTabPlan.test.tsx.
//   C6BD5  Planul 3: `get_daily_payments_by_method` cu intervalul perioadei
//          („Azi” = aceeași zi pe ambele capete) și NICIO citire a view-ului.
//          Mutația care pică: ReportsTab readus pe `from('v_daily_payments_by_method')`.
//   C6BD6  control pe regula de aur: Planul 2 nu cere deloc defalcarea pe bani
//          (nici RPC, nici view). Mutația care pică: cererea făcută și fără
//          `fiscalReports`.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen } from '@testing-library/react'

const { calls } = vi.hoisted(() => ({ calls: [] as { kind: 'rpc' | 'from'; name: string; args?: unknown }[] }))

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
    get_daily_payments_by_method: [
      { day: '2026-11-15', cash_revenue: 30, card_revenue: 0, voucher_revenue: 0, online_revenue: 0, other_revenue: 0, total_revenue: 30 },
    ],
  }
  function chain(name: string) {
    const b: Record<string, unknown> = {}
    for (const m of ['select', 'eq', 'neq', 'gte', 'lte', 'order', 'range', 'in']) b[m] = vi.fn(() => b)
    b.then = (ok: (v: { data: unknown[]; error: null }) => unknown, ko?: (e: unknown) => unknown) =>
      Promise.resolve({ data: ROWS[name] ?? [], error: null }).then(ok, ko)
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
})

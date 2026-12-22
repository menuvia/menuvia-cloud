// Statistici: „Top produse” pe PERIOADA aleasă și „Bon mediu” din definiția
// UNICĂ din bază (lotul C6c, mig 338). Mock-urile oglindesc
// AnalyticsPeriod.test.tsx. (Prefixul C6CA: verificat cu grep, nefolosit.)
//   C6CA1  calea principală: `get_top_products` pe granițele zilei ROMÂNEȘTI a
//          perioadei (30 de zile implicit), sortat pe venit; `v_product_
//          performance` (tot istoricul, comenzi deschise incluse) NU se mai
//          citește; subtitlul arată perioada. „Bon mediu” = `avg_ticket` din
//          `get_average_ticket` (51,60), NU venit / toate comenzile create
//          (200 / 4 = 50,00 — formula veche, care număra și comenzile
//          deschise). Mutațiile care pică: formula veche readusă; topul lăsat
//          pe view.
//   C6CA2  bază fără mig 338 (PGRST202 pe ambele): rezerva pe view (cu
//          subtitlul „total istoric”, adevărat pentru view) și bonul mediu din
//          comenzile plătite — fără ecran de eroare. Mutația care pică:
//          rezerva ștearsă (eroarea urcă).
//   C6CA3  un produs fără bani pe rând (`revenue` NULL) se afișează „—”, nu
//          „0,00 lei”. Mutația care pică: `Number(p.revenue)`.
//   C6CA4  o eroare reală pe RPC-ul topului → ecranul de eroare. Mutația care
//          pică: `catch → null` pe orice eroare.
//   C6CA5  zilele (v_daily_orders, pe created_at) GOALE, dar topul și bonul
//          mediu (pe paid_at) au vânzări — comandă creată ieri, plătită azi:
//          metricile se afișează, NU „Nicio comandă”. Mutația care pică:
//          predicatul vechi `daily.length === 0`.
//   C6CA6  controlul: TOATE sursele goale → ecranul gol rămâne.
//   C6CA7  bază fără mig 338 (RPC-uri lipsă, PGRST202): topul cade pe
//          v_product_performance, care e ISTORIC TOTAL — nu contează ca „are
//          date în perioadă”; perioada goală arată tot ecranul gol. Pică pe
//          predicatul care numără produsele fallback-ului (recenzie).
import { Suspense } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'

type Reply = { data: unknown; error: { message: string; code: string } | null }
const h = vi.hoisted(() => ({
  calls: [] as { kind: 'rpc' | 'from'; name: string; args?: unknown }[],
  reply: {} as Record<string, Reply>,
}))

vi.mock('../../hooks/useIsMobile', () => ({ useIsMobile: () => false }))
vi.mock('../../lib/supabase', () => {
  function chain(name: string) {
    const b: Record<string, unknown> = {}
    for (const m of ['select', 'eq', 'gte', 'lte', 'order', 'limit', 'range']) b[m] = () => b
    b.then = (ok: (v: unknown) => unknown, ko?: (e: unknown) => unknown) =>
      Promise.resolve(h.reply[name] ?? { data: [], error: null }).then(ok, ko)
    return b
  }
  return {
    supabase: {
      from: (t: string) => {
        h.calls.push({ kind: 'from', name: t })
        return chain(t)
      },
      rpc: (fn: string, args: unknown) => {
        h.calls.push({ kind: 'rpc', name: fn, args })
        return chain(fn)
      },
    },
  }
})
vi.mock('recharts', () => {
  const Box = () => null
  return {
    LineChart: Box,
    Line: Box,
    BarChart: Box,
    Bar: Box,
    XAxis: Box,
    YAxis: Box,
    Tooltip: Box,
    ResponsiveContainer: Box,
    CartesianGrid: Box,
    PieChart: Box,
    Pie: Box,
    Cell: Box,
  }
})

import AnalyticsTab from '../AnalyticsTab'

const MISSING = { message: 'Could not find the function', code: 'PGRST202' }
let seq = 0
const tab = () => (
  <Suspense fallback={null}>
    <AnalyticsTab restaurantId={`r-c6ca-${++seq}`} plan="pro" fiscalEnabled />
  </Suspense>
)

beforeEach(() => {
  h.calls.length = 0
  h.reply = {
    // 4 comenzi create (2 deschise), 200 lei încasați: formula veche dădea 50,00.
    v_daily_orders: {
      data: [{ day: '2026-11-15', total_orders: 4, revenue: 200, qr_orders: 1, cash_revenue: 200 }],
      error: null,
    },
    get_top_products: {
      data: [
        { product_id: 'p1', product_name: 'Pizza', emoji: '🍕', quantity: 2, order_count: 2, revenue: 64.2 },
        { product_id: null, product_name: 'Vin pahar', emoji: null, quantity: 1, order_count: 1, revenue: null },
      ],
      error: null,
    },
    get_average_ticket: { data: [{ paid_orders: 2, revenue: 103.2, avg_ticket: 51.6 }], error: null },
    v_product_performance: {
      data: [{ product_name: 'Ciorbă istorică', total_quantity: 9, order_appearances: 5, revenue: 300 }],
      error: null,
    },
    orders: {
      data: [
        { id: 'a', total: 61.2, paid_amount: 61.2 },
        { id: 'b', total: 42, paid_amount: 42 },
      ],
      error: null,
    },
  }
  vi.useFakeTimers({ toFake: ['Date'] })
  // 15 nov 10:00 ora României.
  vi.setSystemTime(new Date('2026-11-15T08:00:00Z'))
})
afterEach(() => {
  vi.useRealTimers()
})

describe('Statistici — top produse și bon mediu din sursa unică', () => {
  it('C6CA1: topul pe perioadă, bonul mediu din bază', async () => {
    const { container } = render(tab())
    expect(await screen.findByText('Pizza')).toBeInTheDocument()
    const top = h.calls.filter((c) => c.kind === 'rpc' && c.name === 'get_top_products')
    expect(top).toHaveLength(1)
    expect(top[0]?.args).toEqual({
      p_restaurant_id: expect.stringMatching(/^r-c6ca-/),
      // 17 oct 00:00 ora României (EEST, UTC+3) … 15 nov 23:59:59.999 (EET, UTC+2).
      p_from: '2026-10-16T21:00:00.000Z',
      p_to: '2026-11-15T21:59:59.999Z',
      p_limit: 10,
      p_sort: 'revenue',
    })
    expect(h.calls.some((c) => c.name === 'v_product_performance')).toBe(false)
    expect(container.textContent).toContain('Top produse · Ultimele 30 zile')

    const avg = h.calls.filter((c) => c.kind === 'rpc' && c.name === 'get_average_ticket')
    expect(avg[0]?.args).toMatchObject({ p_from: '2026-10-17', p_to: '2026-11-15' })
    expect(screen.getByText('51,60 lei')).toBeInTheDocument()
    expect(screen.queryByText('50,00 lei')).toBeNull()
  })

  it('C6CA2: bază fără mig 338 — rezerva pe view și pe comenzile plătite', async () => {
    h.reply.get_top_products = { data: null, error: MISSING }
    h.reply.get_average_ticket = { data: null, error: MISSING }
    const { container } = render(tab())
    expect(await screen.findByText('Ciorbă istorică')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Reîncearcă/ })).toBeNull()
    expect(container.textContent).toContain('Top produse · total istoric')
    // Aceeași definiție, calculată din comenzile plătite: 103,20 / 2.
    expect(screen.getByText('51,60 lei')).toBeInTheDocument()
    expect(h.calls.some((c) => c.kind === 'from' && c.name === 'orders')).toBe(true)
  })

  it('C6CA3: un rând fără bani se afișează „—”, nu „0,00 lei”', async () => {
    render(tab())
    expect(await screen.findByText('Vin pahar')).toBeInTheDocument()
    expect(screen.getByText('64,20 lei')).toBeInTheDocument()
    expect(screen.queryByText('0,00 lei')).toBeNull()
    expect(screen.getAllByText('—').length).toBeGreaterThanOrEqual(1)
  })

  it('C6CA4: eroare reală pe topul din bază → ecranul de eroare', async () => {
    h.reply.get_top_products = { data: null, error: { message: 'upstream timeout', code: '503' } }
    render(tab())
    expect(await screen.findByRole('button', { name: /Reîncearcă/ })).toBeInTheDocument()
    expect(screen.queryByText('Ciorbă istorică')).toBeNull()
  })

  it('C6CA5: zile goale, dar vânzări pe paid_at → metricile, nu ecranul gol', async () => {
    h.reply.v_daily_orders = { data: [], error: null }
    render(tab())
    expect(await screen.findByText('Pizza')).toBeInTheDocument()
    expect(screen.getByText('51,60 lei')).toBeInTheDocument()
    expect(screen.queryByText('Nicio comandă în perioada selectată')).toBeNull()
  })

  it('C6CA6: toate sursele goale → ecranul gol (control)', async () => {
    h.reply.v_daily_orders = { data: [], error: null }
    h.reply.get_top_products = { data: [], error: null }
    h.reply.get_average_ticket = { data: [{ paid_orders: 0, revenue: 0, avg_ticket: null }], error: null }
    render(tab())
    expect(await screen.findByText('Nicio comandă în perioada selectată')).toBeInTheDocument()
    expect(screen.queryByText('Pizza')).toBeNull()
  })

  it('C6CA7: fără mig 338, topul istoric nu ascunde ecranul gol', async () => {
    const missing = { data: null, error: { message: 'Could not find the function', code: 'PGRST202' } }
    h.reply.v_daily_orders = { data: [], error: null }
    h.reply.get_top_products = missing
    h.reply.get_average_ticket = missing
    // Fallback-ul bonului mediu citește comenzile plătite din perioadă: niciuna.
    h.reply.orders = { data: [], error: null }
    render(tab())
    expect(await screen.findByText('Nicio comandă în perioada selectată')).toBeInTheDocument()
    expect(h.calls.some((c) => c.name === 'v_product_performance')).toBe(true)
    expect(screen.queryByText('Ciorbă istorică')).toBeNull()
  })
})

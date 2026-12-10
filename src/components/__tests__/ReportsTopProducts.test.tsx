// Vânzări: „Top produse” și „Bon mediu” din sursa unică din bază (lotul C6c,
// mig 338). Mock-urile oglindesc ReportsDailyPayments.test.tsx. (Prefixul
// C6CR: verificat cu grep, nefolosit înainte.)
//   C6CR1  Planul 3: `get_top_products` cu granițele zilei (instante) și
//          sortarea pe cantitate; `order_items` NU se mai citește; valorile
//          vin din RPC (cu extra + reducere: 64 lei, nu `qty × preț`), iar
//          „Bon mediu” e `avg_ticket` din `get_average_ticket` pe zilele
//          perioadei. Mutațiile care pică: agregarea veche în browser readusă
//          (cere `order_items`, valoarea ar fi 2 × 30 = 60); bonul mediu
//          calculat din comenzile aduse (ar fi 30.00, nu 51.60).
//   C6CR2  regula de aur: pe Planul 2 topul se cere (cantitățile sunt evidență
//          operațională), bonul mediu NU, și nicio sumă pe ecran. Mutația care
//          pică: `get_average_ticket` cerut și fără `fiscalReports`.
//   C6CR3  bază fără mig 338 (PGRST202 pe ambele RPC-uri): calea veche —
//          `order_items` agregate în browser, bonul mediu din comenzile
//          plătite — fără ecran de eroare. Mutația care pică: rezerva ștearsă.
//   C6CR4  o eroare reală pe RPC-ul topului → ecranul de eroare + „Reîncearcă”,
//          nu calea veche (ar afișa tăcut cifrele greșite). Mutația care pică:
//          `catch → null` pe orice eroare în `fetchTopProducts`.
//   C6CR5  zero comenzi CREATE în perioadă (numărătoarea e pe created_at), dar
//          vânzări pe paid_at (topul are rânduri) → raportul, NU „Nicio
//          comandă”. Mutația care pică: predicatul vechi `totalOrders === 0`.
//   C6CR6  controlul: zero comenzi create, zero comenzi plătite ȘI top gol →
//          ecranul gol rămâne. Mutația care pică: starea goală scoasă de tot.
//   C6CR7  recenzie CodeRabbit pe #430: bază fără mig 338 (PGRST202), zero
//          comenzi create, dar o comandă PLĂTITĂ azi → raportul (bonul mediu
//          30.00), NU „Nicio comandă” — topul vechi vine din comenzile create,
//          deci e gol. Mutația care pică: predicatul fără `paidCount === 0`.
//          Exportul CSV e activ în același scenariu (pica pe `totalOrders === 0`).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen } from '@testing-library/react'

const { calls, errors, flags } = vi.hoisted(() => ({
  calls: [] as { kind: 'rpc' | 'from'; name: string; args?: unknown }[],
  errors: {} as Record<string, { message: string; code: string }>,
  // noCreated: interogarea pe created_at întoarce zero comenzi (cea pe paid_at
  // rămâne); noPaid: invers, cea pe paid_at e goală; noTop: `get_top_products`
  // întoarce zero rânduri.
  flags: { noCreated: false, noPaid: false, noTop: false },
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
    get_top_products: [
      { product_id: 'p9', product_name: 'Pizza cu extra', emoji: '🍕', quantity: 2, order_count: 2, revenue: 64.2 },
    ],
    get_average_ticket: [{ paid_orders: 2, revenue: 103.2, avg_ticket: 51.6 }],
    get_daily_payments_by_method: [
      { day: '2026-11-15', cash_revenue: 30, card_revenue: 0, voucher_revenue: 0, online_revenue: 0, other_revenue: 0, total_revenue: 30 },
    ],
  }
  function chain(name: string) {
    const b: Record<string, unknown> = {}
    let byCreated = false
    let byPaid = false
    for (const m of ['select', 'eq', 'neq', 'lte', 'order', 'range', 'in']) b[m] = vi.fn(() => b)
    b.gte = vi.fn((col: string) => {
      if (col === 'created_at') byCreated = true
      if (col === 'paid_at') byPaid = true
      return b
    })
    const rows = () => {
      if (name === 'orders' && byCreated && flags.noCreated) return []
      if (name === 'orders' && byPaid && flags.noPaid) return []
      if (name === 'get_average_ticket' && flags.noPaid) return []
      if (name === 'get_top_products' && flags.noTop) return []
      return ROWS[name] ?? []
    }
    b.then = (ok: (v: unknown) => unknown, ko?: (e: unknown) => unknown) =>
      Promise.resolve(
        errors[name] ? { data: null, error: errors[name] } : { data: rows(), error: null },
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
  flags.noCreated = false
  flags.noPaid = false
  flags.noTop = false
  vi.useFakeTimers({ toFake: ['Date'] })
  // 15 nov 10:00 ora României.
  vi.setSystemTime(new Date('2026-11-15T08:00:00Z'))
})
afterEach(() => {
  vi.useRealTimers()
})

describe('ReportsTab — top produse și bon mediu din sursa unică', () => {
  it('C6CR1: Planul 3 citește RPC-urile, nu agregă în browser', async () => {
    render(<ReportsTab restaurantId="r1" fiscalReports />)
    expect(await screen.findByText('Pizza cu extra')).toBeInTheDocument()
    const top = calls.filter((c) => c.kind === 'rpc' && c.name === 'get_top_products')
    expect(top).toHaveLength(1)
    expect(top[0]?.args).toEqual({
      p_restaurant_id: 'r1',
      p_from: '2026-11-14T22:00:00.000Z',
      p_to: '2026-11-15T21:59:59.999Z',
      p_limit: 10,
      p_sort: 'quantity',
    })
    expect(calls.some((c) => c.kind === 'from' && c.name === 'order_items')).toBe(false)
    expect(screen.queryByText('Supă de roșii')).toBeNull()
    // Valoarea din RPC (64,20 → „64 lei”; prețul mediu 32,10), nu 2 × 30.
    expect(screen.getAllByText('64 lei').length).toBeGreaterThanOrEqual(1)
    expect(screen.getAllByText('32.10 lei').length).toBeGreaterThanOrEqual(1)
    // Bonul mediu: definiția unică din bază, pe zilele perioadei.
    const avg = calls.filter((c) => c.kind === 'rpc' && c.name === 'get_average_ticket')
    expect(avg).toHaveLength(1)
    expect(avg[0]?.args).toEqual({ p_restaurant_id: 'r1', p_from: '2026-11-15', p_to: '2026-11-15' })
    expect(screen.getByText('51.60 lei')).toBeInTheDocument()
    expect(screen.queryByText('30.00 lei')).toBeNull()
  })

  it('C6CR2: Planul 2 — topul fără bani, fără bon mediu', async () => {
    const { container } = render(<ReportsTab restaurantId="r1" fiscalReports={false} />)
    expect(await screen.findByText('Pizza cu extra')).toBeInTheDocument()
    expect(calls.some((c) => c.kind === 'rpc' && c.name === 'get_top_products')).toBe(true)
    expect(calls.some((c) => c.name === 'get_average_ticket')).toBe(false)
    expect(container.textContent ?? '').not.toMatch(/\blei\b/)
  })

  it('C6CR3: bază fără mig 338 — calea veche, fără ecran de eroare', async () => {
    errors.get_top_products = { message: 'Could not find the function', code: 'PGRST202' }
    errors.get_average_ticket = { message: 'Could not find the function', code: 'PGRST202' }
    render(<ReportsTab restaurantId="r1" fiscalReports />)
    expect(await screen.findByText('Supă de roșii')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Reîncearcă/ })).not.toBeInTheDocument()
    expect(calls.some((c) => c.kind === 'from' && c.name === 'order_items')).toBe(true)
    // Bonul mediu: aceeași definiție, din comanda plătită (30 / 1).
    expect(screen.getByText('30.00 lei')).toBeInTheDocument()
  })

  it('C6CR4: eroare reală pe topul din bază → ecranul de eroare', async () => {
    errors.get_top_products = { message: 'upstream timeout', code: '503' }
    render(<ReportsTab restaurantId="r1" fiscalReports />)
    expect(await screen.findByRole('button', { name: /Reîncearcă/ })).toBeInTheDocument()
    expect(screen.queryByText('Supă de roșii')).not.toBeInTheDocument()
    expect(calls.some((c) => c.kind === 'from' && c.name === 'order_items')).toBe(false)
  })

  it('C6CR5: zero comenzi create, dar vânzări pe paid_at → raportul, nu ecranul gol', async () => {
    flags.noCreated = true
    render(<ReportsTab restaurantId="r1" fiscalReports />)
    expect(await screen.findByText('Pizza cu extra')).toBeInTheDocument()
    expect(screen.queryByText('Nicio comandă în această perioadă.')).toBeNull()
    expect(screen.getByText('51.60 lei')).toBeInTheDocument()
  })

  it('C6CR6: zero comenzi create, plătite și top gol → ecranul gol (control)', async () => {
    flags.noCreated = true
    flags.noPaid = true
    flags.noTop = true
    render(<ReportsTab restaurantId="r1" fiscalReports />)
    expect(await screen.findByText('Nicio comandă în această perioadă.')).toBeInTheDocument()
    expect(screen.queryByText('Pizza cu extra')).toBeNull()
  })

  it('C6CR7: fără mig 338, doar o comandă plătită azi → raportul, nu ecranul gol', async () => {
    errors.get_top_products = { message: 'Could not find the function', code: 'PGRST202' }
    errors.get_average_ticket = { message: 'Could not find the function', code: 'PGRST202' }
    flags.noCreated = true
    render(<ReportsTab restaurantId="r1" fiscalReports />)
    // Bonul mediu din comanda plătită (30 / 1): raportul s-a randat.
    expect(await screen.findByText('30.00 lei')).toBeInTheDocument()
    expect(screen.queryByText('Nicio comandă în această perioadă.')).toBeNull()
    // Topul vechi (din comenzile create) e gol: nicio citire de order_items.
    expect(calls.some((c) => c.kind === 'from' && c.name === 'order_items')).toBe(false)
    // Exportul urmează aceeași condiție ca ecranul gol: cu încasări în perioadă
    // CSV-ul nu e blocat (pica pe `totalOrders === 0`).
    expect(screen.getByRole('button', { name: /Export CSV/ })).not.toBeDisabled()
  })
})

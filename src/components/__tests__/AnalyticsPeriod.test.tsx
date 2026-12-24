// Fila Statistici urmează perioada aleasă (lotul C6b): „Azi”, 7/14/30 de zile
// sau un interval ales, pe ZIUA ROMÂNEASCĂ, cu ambele capete trimise
// serverului. Mock-urile oglindesc AnalyticsLang.test.tsx (recharts inert aici).
//   C6BP7  implicit (30 de zile): `v_daily_orders` cerut pe [azi − 29, azi],
//          cu `lte` pe azi. Mutația care pică: `lte` scos (doar `gte`).
//   C6BP8  „Azi” la 00:30 ora României (21:30Z, ziua UTC e încă ieri): cererea
//          e pe 15 nov pe AMBELE capete, eticheta „Azi”. Mutația care pică:
//          ziua UTC (`toISOString().slice(0, 10)`) în locul celei românești.
//   C6BP9  intervalul ales: câmpurile de dată rămân montate cât se încarcă
//          (antetul nu mai dispare cu scheletul), cererea e pe [from, to], iar
//          eticheta arată intervalul. Mutațiile care pică: antetul readus doar
//          după încărcare (câmpul dispare sub degetul omului); intervalul
//          ignorat (cererea rămâne pe 30 de zile).
//   C6BP10 gate-ul rămâne: în afara României nimic nu se cere (control: în
//          România se cere).
//   C6BP11 două schimbări rapide de dată: răspunsul cererii VECHI, sosit după
//          cel nou, nu mai ajunge pe ecran. Mutația care pică: guard-ul de
//          secvență scos din `loadData`.
//   C6BR7  recenzie CodeRabbit pe #420: „Azi” lăsat deschis peste miezul nopții
//          românesc (23:50 → 00:00:30, instante ISO, ziua NU vine din fusul
//          gazdei; verificarea declanșată de revenirea în prim-plan — `focus`,
//          aceeași funcție pe care o rulează intervalul de 60 s, fără a falsifica
//          `setInterval`, pe care îl folosește și `waitFor`) cere ziua NOUĂ pe
//          ambele capete, iar răspunsul cererii pe
//          ziua veche, sosit după, nu mai ajunge pe ecran. Mutația care pică:
//          ziua calculată o singură dată (`toRomaniaYMD(new Date())` în loc de
//          `useRomaniaTodayYmd()`) — nu pleacă nicio cerere pe 16 nov.
//   C6BR8  control pozitiv al lui C6BR7: un interval ales din trecut NU se
//          re-cere și nu-și schimbă eticheta la miezul nopții. Mutația care
//          pică: încărcarea legată de ziua brută în loc de capetele intervalului
//          (sau intervalul resetat la rollover).
//   C6BP12 unirea cu lotul C6a: intervalul ales supraviețuiește demontării filei
//          (perioada ȘI capetele, `useSessionChoice`), iar cererea remontării e
//          pe el. Control: cu `sessionStorage` golit, fila pornește pe 30 de
//          zile. Mutația care pică: doar perioada păstrată (intervalul revine
//          pe ziua de azi) sau `useState` în locul `useSessionChoice`.
//   C6BP13 un interval peste 62 de zile are o bară pe SĂPTĂMÂNĂ (`chartSeries`,
//          lotul C6a), iar titlurile o spun. Control: pe 30 de zile rămân „pe
//          zi”. Mutația care pică: titlul fix „Venit pe zi” (bare săptămânale
//          prezentate drept zile).
// `sessionStorage` se golește înaintea fiecărui test: alegerea se păstrează pe
// sesiune, deci „Alt interval” dintr-un test ar porni următorul pe el.
import { Suspense } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'

type DailyReply = { data: unknown[]; error: null }
const h = vi.hoisted(() => ({
  filters: [] as [string, string, string, unknown][],
  tables: [] as string[],
  // Răspunsul ținut în zbor pentru cererea cu `gte` = `key` (C6BP11).
  hold: null as { key: string; promise: Promise<DailyReply> } | null,
}))

vi.mock('../../hooks/useIsMobile', () => ({ useIsMobile: () => false }))
vi.mock('../../lib/supabase', () => ({
  supabase: {
    from: (table: string) => {
      h.tables.push(table)
      const b: Record<string, unknown> = {}
      for (const m of ['select', 'eq', 'order', 'limit']) b[m] = () => b
      let since: unknown = null
      for (const m of ['gte', 'lte'])
        b[m] = (col: string, val: unknown) => {
          h.filters.push([table, m, col, val])
          if (m === 'gte') since = val
          return b
        }
      const data =
        table === 'v_daily_orders'
          ? [{ day: '2026-11-15', total_orders: 2, revenue: 80, qr_orders: 1, cash_revenue: 80 }]
          : []
      b.then = (ok: (v: unknown) => unknown, ko?: (e: unknown) => unknown) =>
        (h.hold && table === 'v_daily_orders' && since === h.hold.key
          ? h.hold.promise
          : Promise.resolve({ data, error: null })
        ).then(ok, ko)
      return b
    },
    // Top produse + bon mediu (mig 338, lotul C6c): gol aici — testele de
    // perioadă privesc `v_daily_orders`.
    rpc: () => ({
      then: (ok: (v: unknown) => unknown, ko?: (e: unknown) => unknown) =>
        Promise.resolve({ data: [], error: null }).then(ok, ko),
    }),
  },
}))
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

let seq = 0
const nextId = () => `r-c6bp-${++seq}`
const tab = (id: string, fiscalEnabled: boolean | null = true) => (
  <Suspense fallback={null}>
    <AnalyticsTab restaurantId={id} plan="pro" fiscalEnabled={fiscalEnabled} />
  </Suspense>
)
const dailyFilters = () => h.filters.filter(([t]) => t === 'v_daily_orders').map(([, m, c, v]) => [m, c, v])

beforeEach(() => {
  window.sessionStorage.clear()
  h.filters.length = 0
  h.tables.length = 0
  h.hold = null
  vi.useFakeTimers({ toFake: ['Date'] })
})
afterEach(() => {
  vi.useRealTimers()
})

describe('Statistici — perioada aleasă', () => {
  it('C6BP7: implicit ultimele 30 de zile, mărginit și sus', async () => {
    vi.setSystemTime(new Date('2026-11-15T08:00:00Z'))
    render(tab(nextId()))
    await screen.findByText('Venit pe zi')
    expect(dailyFilters()).toEqual([
      ['gte', 'day', '2026-10-17'],
      ['lte', 'day', '2026-11-15'],
    ])
  })

  it('C6BP8: „Azi” pe ziua românească, chiar după miezul nopții', async () => {
    // 00:30 pe 15 nov la București = 21:30Z pe 14 nov.
    vi.setSystemTime(new Date('2026-11-14T22:30:00Z'))
    render(tab(nextId()))
    await screen.findByText('Venit pe zi')
    h.filters.length = 0
    fireEvent.click(screen.getByRole('button', { name: 'Azi' }))
    await screen.findByText('Venit pe zi')
    expect(dailyFilters()).toEqual([
      ['gte', 'day', '2026-11-15'],
      ['lte', 'day', '2026-11-15'],
    ])
    expect(screen.getByRole('button', { name: 'Azi' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('C6BP9: intervalul ales — câmpurile rămân, cererea și eticheta urmează intervalul', async () => {
    vi.setSystemTime(new Date('2026-11-15T08:00:00Z'))
    render(tab(nextId()))
    await screen.findByText('Venit pe zi')
    fireEvent.click(screen.getByRole('button', { name: 'Alt interval' }))
    const from = await screen.findByLabelText('De la data')
    // Schimbarea pornește o încărcare: câmpul NU se demontează între timp.
    act(() => {
      fireEvent.change(from, { target: { value: '2026-10-01' } })
    })
    expect(screen.getByLabelText('De la data')).toBe(from)
    expect(from).toHaveValue('2026-10-01')
    await screen.findByText('Venit pe zi')
    h.filters.length = 0
    fireEvent.change(screen.getByLabelText('Până la data'), { target: { value: '2026-10-31' } })
    await screen.findByText('Venit pe zi')
    expect(dailyFilters()).toEqual([
      ['gte', 'day', '2026-10-01'],
      ['lte', 'day', '2026-10-31'],
    ])
    expect(screen.getByText('01.10.2026 – 31.10.2026')).toBeInTheDocument()
  })

  it('C6BP10: în afara României nu se cere nimic; în România, da', async () => {
    vi.setSystemTime(new Date('2026-11-15T08:00:00Z'))
    render(tab(nextId(), false))
    expect(
      await screen.findByText(/disponibile doar pentru restaurantele din România/),
    ).toBeInTheDocument()
    expect(h.tables).toEqual([])
    render(tab(nextId()))
    await screen.findByText('Venit pe zi')
    expect(h.tables).toContain('v_daily_orders')
  })

  it('C6BP11: răspunsul unei cereri vechi nu suprascrie intervalul nou', async () => {
    vi.setSystemTime(new Date('2026-11-15T08:00:00Z'))
    render(tab(nextId()))
    await screen.findByText('Venit pe zi')
    fireEvent.click(screen.getByRole('button', { name: 'Alt interval' }))
    await screen.findByText('Venit pe zi')

    let release: (v: DailyReply) => void = () => undefined
    h.hold = {
      key: '2026-10-01',
      promise: new Promise<DailyReply>((res) => {
        release = res
      }),
    }
    fireEvent.change(screen.getByLabelText('De la data'), { target: { value: '2026-10-01' } })
    fireEvent.change(screen.getByLabelText('De la data'), { target: { value: '2026-10-05' } })
    expect(await screen.findByText('80,00 lei')).toBeInTheDocument()

    await act(async () => {
      release({ data: [{ day: '2026-10-01', total_orders: 9, revenue: 999, qr_orders: 0, cash_revenue: 999 }], error: null })
      await new Promise((r) => setTimeout(r, 0))
    })
    expect(screen.queryByText('999,00 lei')).toBeNull()
    expect(screen.getByText('80,00 lei')).toBeInTheDocument()
  })

  it('C6BR7: „Azi” peste miezul nopții românesc cere ziua nouă', async () => {
    // 23:50 pe 15 nov la București (EET, UTC+2) = 21:50Z.
    vi.setSystemTime(new Date('2026-11-15T21:50:00Z'))
    render(tab(nextId()))
    await screen.findByText('Venit pe zi')

    let release: (v: DailyReply) => void = () => undefined
    h.hold = {
      key: '2026-11-15',
      promise: new Promise<DailyReply>((res) => {
        release = res
      }),
    }
    h.filters.length = 0
    fireEvent.click(screen.getByRole('button', { name: 'Azi' }))
    expect(dailyFilters()).toEqual([
      ['gte', 'day', '2026-11-15'],
      ['lte', 'day', '2026-11-15'],
    ])

    // 00:00:30 pe 16 nov la București = 22:00:30Z; tableta revine în prim-plan
    // (aceeași verificare pe care o rulează și intervalul de 60 s).
    h.filters.length = 0
    act(() => {
      vi.setSystemTime(new Date('2026-11-15T22:00:30Z'))
      window.dispatchEvent(new Event('focus'))
    })
    expect(dailyFilters()).toEqual([
      ['gte', 'day', '2026-11-16'],
      ['lte', 'day', '2026-11-16'],
    ])
    expect(await screen.findByText('80,00 lei')).toBeInTheDocument()

    await act(async () => {
      release({ data: [{ day: '2026-11-15', total_orders: 9, revenue: 999, qr_orders: 0, cash_revenue: 999 }], error: null })
      await new Promise((r) => setTimeout(r, 0))
    })
    expect(screen.queryByText('999,00 lei')).toBeNull()
    expect(screen.getByText('80,00 lei')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Azi' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('C6BR8: un interval din trecut rămâne neschimbat la miezul nopții', async () => {
    vi.setSystemTime(new Date('2026-11-15T21:50:00Z'))
    render(tab(nextId()))
    await screen.findByText('Venit pe zi')
    fireEvent.click(screen.getByRole('button', { name: 'Alt interval' }))
    await screen.findByText('Venit pe zi')
    fireEvent.change(screen.getByLabelText('De la data'), { target: { value: '2026-10-01' } })
    await screen.findByText('Venit pe zi')
    fireEvent.change(screen.getByLabelText('Până la data'), { target: { value: '2026-10-31' } })
    await screen.findByText('01.10.2026 – 31.10.2026')

    h.filters.length = 0
    act(() => {
      vi.setSystemTime(new Date('2026-11-15T22:00:30Z'))
      window.dispatchEvent(new Event('focus'))
    })
    expect(dailyFilters()).toEqual([])
    expect(screen.getByText('01.10.2026 – 31.10.2026')).toBeInTheDocument()
  })

  it('C6BP12: intervalul ales rămâne după demontarea filei', async () => {
    vi.setSystemTime(new Date('2026-11-15T08:00:00Z'))
    const first = render(tab(nextId()))
    await screen.findByText('Venit pe zi')
    fireEvent.click(screen.getByRole('button', { name: 'Alt interval' }))
    await screen.findByText('Venit pe zi')
    fireEvent.change(screen.getByLabelText('De la data'), { target: { value: '2026-10-01' } })
    await screen.findByText('Venit pe zi')
    fireEvent.change(screen.getByLabelText('Până la data'), { target: { value: '2026-10-31' } })
    await screen.findByText('01.10.2026 – 31.10.2026')
    first.unmount()

    // Fila revenită pornește de unde a rămas: butonul, câmpurile și cererea.
    h.filters.length = 0
    const second = render(tab(nextId()))
    await screen.findByText('Venit pe zi')
    expect(screen.getByRole('button', { name: 'Alt interval' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByLabelText('De la data')).toHaveValue('2026-10-01')
    expect(screen.getByLabelText('Până la data')).toHaveValue('2026-10-31')
    expect(dailyFilters()).toEqual([
      ['gte', 'day', '2026-10-01'],
      ['lte', 'day', '2026-10-31'],
    ])
    second.unmount()

    // Control: fără alegerea salvată, iar ultimele 30 de zile.
    window.sessionStorage.clear()
    render(tab(nextId()))
    await screen.findByText('Venit pe zi')
    expect(screen.getByRole('button', { name: '30 zile' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('C6BP13: peste 62 de zile graficele sunt pe săptămâni, iar titlurile o spun', async () => {
    vi.setSystemTime(new Date('2026-11-15T08:00:00Z'))
    render(tab(nextId()))
    await screen.findByText('Venit pe zi')
    expect(screen.getByText('Comenzi pe zi')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Alt interval' }))
    await screen.findByText('Venit pe zi')
    // 1 iulie – 15 noiembrie = 138 de zile.
    fireEvent.change(screen.getByLabelText('De la data'), { target: { value: '2026-07-01' } })
    expect(await screen.findByText('Venit pe săptămână')).toBeInTheDocument()
    expect(screen.getByText('Comenzi pe săptămână')).toBeInTheDocument()
    expect(screen.queryByText('Venit pe zi')).toBeNull()
    expect(screen.queryByText('Comenzi pe zi')).toBeNull()
  })
})

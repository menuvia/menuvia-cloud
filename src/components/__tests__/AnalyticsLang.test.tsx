// Fila Statistici în limba personalului (lotul L7): AnalyticsTab citește
// namespace-ul `analytics` („Reîncearcă” și clasele de erori din `common`).
// (Prefixul AY: verificat cu grep în src/, tests/, e2e/, supabase/tests, docs
// și CLAUDE.md, nefolosit înainte; AY6–AY7 sunt pure, în
// src/lib/__tests__/analyticsLang.test.ts.)
// recharts e înlocuit cu un dublu care randează EXACT ce ajunge la ecran din
// grafice: etichetele zilelor de pe axă (din `data`), numele feliilor (din
// `data` al lui Pie) și numele seriei din tooltip (al doilea element întors de
// `formatter`) — altfel testul ar fi orb la tot textul graficelor.
//   AY0  control POZITIV al verificării „fără text românesc”: fila randată în
//        română, comparată cu dicționarul englez, ARE resturi.
//   AY1  fără provider (azi, mereu româna): textele de dinainte, cu pluralele
//        FALSE („Ultimele 30 zile”, „7 zile”), „Bon mediu”, „Cant.”, feliile
//        „Cash”/„Tichete de masă”, ziua „03.11” pe axă, seria „Venit” în
//        tooltip, „Anonim” pentru un ospătar fără nume, sumele în „lei” cu
//        virgulă zecimală („200,00 lei”, „50,00 lei”, AY8).
//   AY2  fila în engleză, fără resturi românești: „Last 30 days”, „7 days”,
//        „Average ticket”, feliile „Meal vouchers”/„Waiter”, ziua „03/11”,
//        seria „Revenue”; banii rămân „… lei”, cu punct zecimal. Mutația
//        care pică: `name: 'Tichete de masă'` readus în `payPie`.
//   AY3  germana și franceza: „Letzte 30 Tage”, ziua „03.11.”, „30 derniers
//        jours”, fără resturi.
//   AY4  eroarea de încărcare: în română EXACT textul românesc al serverului
//        (ca `toUserMessage`); în engleză rezerva tradusă, FĂRĂ mesajul
//        românesc, și „Try again”; pe ACEEAȘI rădăcină, trecut în germană, se
//        retraduce (eroarea e ținută ca DATĂ). Mutația care pică:
//        `setError(toUserMessage(e, …))` cu text compus la încărcare.
//   AY5  restaurantul din afara României (gate-ul fiscal neschimbat, nimic
//        nu se încarcă): mesajul în franceză, fără rest românesc.
//   AY8  banii în forma limbii personalului (decizie de fondator, lotul M2):
//        cardurile (venit, bon mediu), tooltip-urile (venit pe zi, metodă de
//        plată), coloanele de venit din cele două tabele și gradațiile axei de
//        venit trec prin `fmt.money`/`fmt.amount` — „2.469,00 lei”,
//        „1.234,50 lei”, „10.000,00 lei”, axa „1.500” în română; „2,469.00
//        lei”, „1,234.50 lei”, axa „1,500” în engleză; spațiul neîntrerupt
//        îngust ca separator de mii în franceză. Control POZITIV: forma
//        engleză lipsește din română și invers, iar „—” rămâne pentru bonul
//        mediu fără comenzi. Mutațiile care pică: orice `toFixed(…)} lei`
//        readus (dă „2469 lei”/„1234.50 lei” în toate limbile) și axa fără
//        `tickFormatter` (fără „Y:1.500”).
//   XD10 lotul C6a: graficele zilnice au FIECARE zi a ferestrei — pe 30 de
//        zile, 30 de puncte de la 17.10 la 15.11, în ordine; ziua cu comenzi
//        (03.11) are venitul ei, toate celelalte 0. Mutația care pică: seria
//        din rândurile `v_daily_orders` (un punct, doar ziua cu comenzi).
//   XP7  lotul C6a: perioada aleasă („7 zile”) supraviețuiește demontării
//        filei, iar butoanele perioadei au `aria-pressed`. Control: la
//        prima montare, „30 zile” e apăsat. Mutația care pică:
//        `useState(ANALYTICS_DEFAULT_PERIOD)` readus în locul
//        `useSessionChoice`. (Intervalul ales: C6BP12, AnalyticsPeriod.test.tsx.)
//   XR1  recenzia CodeRabbit pe #397 (prefixul XR: verificat cu grep în src/,
//        tests/, e2e/, supabase/, docs și CLAUDE.md, nefolosit înainte; XR2–XR4
//        în ReportsLang.test.tsx, dailySeries.test.ts și reports.test.ts):
//        rezumatul și graficul au ACEEAȘI fereastră. Dublura aplică filtrele de
//        interval pe `day`, ca serverul, iar datele au și ziua de MÂINE (o
//        cerere pornită înainte de miezul nopții și citită după): cardurile
//        arată 03.11 + azi (250 lei, nu 750), iar graficul însumează tot 250.
//        Mutația care pică: `.lte('day', today)` scos din cerere (cardurile
//        numără și ziua de mâine, graficul nu). Control POZITIV: capătul de sus
//        e INCLUS — ziua de azi (50 lei) e în carduri și pe ultimul punct.
// Ceasul e FIX (doar `Date`, 15 nov 2026 la prânz): fereastra de 30 de zile
// conține 03.11, ziua din date, oricând ar rula CI-ul. `sessionStorage` se
// golește înaintea fiecărui test (intervalul ales se păstrează pe sesiune).
import { Suspense, type ReactNode } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

const h = vi.hoisted(() => ({ result: vi.fn() }))
// Un filtru de interval cerut de filă: [coloană, operator, valoare].
type RangeFilter = [string, 'gte' | 'lte', unknown]

vi.mock('../../hooks/useIsMobile', () => ({ useIsMobile: () => false }))
vi.mock('../../lib/supabase', () => ({
  supabase: {
    from: (table: string) => {
      const b: Record<string, unknown> = {}
      // Filtrele de interval cerute ajung la rezultat: XR1 simulează serverul,
      // care le aplică; ceilalți le ignoră.
      const range: RangeFilter[] = []
      for (const m of ['select', 'eq', 'order', 'limit']) b[m] = () => b
      for (const op of ['gte', 'lte'] as const)
        b[op] = (col: string, val: unknown) => {
          range.push([col, op, val])
          return b
        }
      b.then = (ok: (v: unknown) => unknown, ko?: (e: unknown) => unknown) =>
        Promise.resolve(h.result(table, range)).then(ok, ko)
      return b
    },
    // Top produse + bon mediu din sursa unică (mig 338, lotul C6c).
    rpc: (fn: string) => ({
      then: (ok: (v: unknown) => unknown, ko?: (e: unknown) => unknown) =>
        Promise.resolve(h.result(fn)).then(ok, ko),
    }),
  },
}))
vi.mock('recharts', async () => {
  const { createElement, Fragment } = await import('react')
  type Kids = { children?: ReactNode }
  const Pass = ({ children }: Kids) => createElement(Fragment, null, children)
  const Nothing = () => null
  // Axa Y: randează gradația unei valori-sondă când axa are `tickFormatter`
  // (doar axa de venit) — altfel forma gradațiilor ar fi invizibilă testului.
  const YAxis = ({ tickFormatter }: { tickFormatter?: (v: unknown) => string }) =>
    tickFormatter ? createElement('span', null, `Y:${tickFormatter(1500)}`) : null
  const Chart = ({ data, children }: Kids & { data?: Array<Record<string, unknown>> }) =>
    createElement(
      'div',
      { 'data-chart': '' },
      // Un element per punct (eticheta EXACTĂ, căutabilă cu getAllByText) cu
      // venitul în atribut — o zi fără vânzări e un punct cu 0, nu lipsește.
      (data ?? []).map((d, i) =>
        createElement(
          'span',
          { key: i, 'data-day': '', 'data-revenue': d.revenue === undefined ? undefined : String(d.revenue) },
          String(d.day ?? d.hour ?? ''),
        ),
      ),
      children,
    )
  const Pie = ({ data }: { data: Array<{ name: string }> }) =>
    createElement(
      'ul',
      null,
      data.map((d) => createElement('li', { key: d.name }, d.name)),
    )
  const Tooltip = ({ formatter }: { formatter?: (v: unknown) => unknown[] }) =>
    formatter ? createElement('span', null, `${String(formatter(12.5)[0])} ${String(formatter(12.5)[1] ?? '')}`) : null
  return {
    LineChart: Chart,
    BarChart: Chart,
    PieChart: Pass,
    ResponsiveContainer: Pass,
    Pie,
    Tooltip,
    Line: Nothing,
    Bar: Nothing,
    XAxis: Nothing,
    YAxis,
    CartesianGrid: Nothing,
    Cell: Nothing,
  }
})

import AnalyticsTab from '../AnalyticsTab'
import { preloadNamespace, type Dict } from '../../i18n/core'
import { analyticsNs } from '../../i18n/ns/analytics'
import { commonNs } from '../../i18n/ns/common'
import anRo from '../../i18n/ns/analytics/ro'
import anEn from '../../i18n/ns/analytics/en'
import anFr from '../../i18n/ns/analytics/fr'
import anDe from '../../i18n/ns/analytics/de'
import commonRo from '../../i18n/ns/common/ro'
import commonEn from '../../i18n/ns/common/en'
import commonFr from '../../i18n/ns/common/fr'
import commonDe from '../../i18n/ns/common/de'
import { UiLangScope } from '../../i18n/UiLangContext'
import type { StaffLang } from '../../i18n/langs'

beforeAll(async () => {
  const langs: StaffLang[] = ['en', 'fr', 'de']
  await Promise.all(langs.flatMap((l) => [preloadNamespace(analyticsNs, l), preloadNamespace(commonNs, l)]))
})

const DATA: Record<string, { data: unknown[]; error: null }> = {
  v_daily_orders: {
    data: [
      {
        // `v_daily_orders.day` e o coloană `date`: PostgREST o întoarce ca
        // „YYYY-MM-DD”, iar axa o formatează ca DATĂ (`formatYmd`, lotul G2b).
        day: '2026-11-03',
        total_orders: 4,
        revenue: 200,
        qr_orders: 1,
        cash_revenue: 120,
        card_revenue: 0,
        voucher_revenue: 80,
        online_revenue: 0,
        other_revenue: 0,
      },
    ],
    error: null,
  },
  get_top_products: {
    data: [{ product_id: 'p1', product_name: 'Ciorbă de burtă', emoji: null, quantity: 3, order_count: 2, revenue: 75 }],
    error: null,
  },
  get_average_ticket: { data: [{ paid_orders: 4, revenue: 200, avg_ticket: 50 }], error: null },
  v_waiter_performance: {
    data: [{ user_id: 'u-anon', orders_entered: 3, orders_served: 2, revenue_collected: 150 }],
    error: null,
  },
  v_hourly_distribution: { data: [{ hour: 13, order_count: 4 }], error: null },
  restaurant_memberships: { data: [], error: null },
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-11-15T10:00:00Z'))
  window.sessionStorage.clear()
  h.result.mockReset().mockImplementation((table: string) => DATA[table] ?? { data: [], error: null })
})
afterEach(() => {
  vi.useRealTimers()
})

// Cache-ul de sesiune al filei e pe (restaurant, interval): fiecare test are
// restaurantul lui, ca o rulare să nu servească datele alteia.
let seq = 0
const nextId = () => `r-ay-${++seq}`
function tree(lang: StaffLang | null, node: ReactNode) {
  const inner = <Suspense fallback={null}>{node}</Suspense>
  return lang ? <UiLangScope lang={lang}>{inner}</UiLangScope> : inner
}
const tab = (id: string, fiscalEnabled: boolean | null = true) => (
  <AnalyticsTab restaurantId={id} plan="pro" fiscalEnabled={fiscalEnabled} />
)

const TARGETS: Record<'en' | 'fr' | 'de', readonly [Dict, Dict]> = {
  en: [anEn as Dict, commonEn as Dict],
  fr: [anFr as Dict, commonFr as Dict],
  de: [anDe as Dict, commonDe as Dict],
}
const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const containsWhole = (text: string, piece: string): boolean =>
  new RegExp(`(?<!\\p{L})${escapeRe(piece)}(?!\\p{L})`, 'u').test(text)
function nodeText(root: Node): string {
  const parts: string[] = []
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let n = walker.nextNode(); n; n = walker.nextNode()) parts.push(n.nodeValue ?? '')
  return parts.join('\n')
}
function romanianLeftovers(text: string, lang: 'en' | 'fr' | 'de'): string[] {
  const formsOf = (v: unknown): string[] =>
    typeof v === 'string' ? [v] : v && typeof v === 'object' ? (Object.values(v) as string[]) : []
  const out: string[] = []
  const sources: readonly [Dict, Dict] = [anRo as Dict, commonRo as Dict]
  sources.forEach((src, i) => {
    const target = TARGETS[lang][i]!
    for (const [k, v] of Object.entries(src)) {
      const own = formsOf(target[k]).join('\n')
      for (const form of formsOf(v))
        for (const piece of form.split(/\{\w+\}/)) {
          const p = piece.trim()
          // ≥ 4: „Card”, „Cash”, „Venit” sunt scurte, dar sunt chiar textele filei.
          if (p.length >= 4 && !own.includes(p) && containsWhole(text, p)) out.push(`${k}: ${p}`)
        }
    }
  })
  return out
}

describe('Statistici în limba personalului', () => {
  it('AY0: control pozitiv — fila românească are resturi față de engleză', async () => {
    const { container } = render(tree(null, tab(nextId())))
    await screen.findByText('Venit pe zi')
    const left = romanianLeftovers(nodeText(container), 'en')
    expect(left.some((l) => l.startsWith('chart_revenue:'))).toBe(true)
    expect(left.some((l) => l.startsWith('method_voucher:'))).toBe(true)
  })

  it('AY1: fără provider, româna de dinainte', async () => {
    const { container } = render(tree(null, tab(nextId())))
    // Antetul perioadei se vede și în timpul încărcării (lotul C6b): întâi
    // datele, apoi eticheta.
    await screen.findByText('Venit pe zi')
    expect(screen.getByText('Ultimele 30 zile')).toBeInTheDocument()
    for (const d of [7, 14, 30]) expect(screen.getByRole('button', { name: `${d} zile` })).toBeInTheDocument()
    for (const s of ['Comenzi', 'Venit', 'Bon mediu', 'Rata QR', 'Venit pe zi', 'Comenzi pe zi'])
      expect(screen.getAllByText(s).length, s).toBeGreaterThan(0)
    expect(screen.getByText('200,00 lei')).toBeInTheDocument()
    expect(screen.getByText('50,00 lei')).toBeInTheDocument()
    expect(screen.getByText('Sursă comenzi')).toBeInTheDocument()
    expect(screen.getByText('Metodă plată')).toBeInTheDocument()
    for (const s of ['Cash', 'Tichete de masă', 'QR', 'Ospătar']) expect(screen.getAllByText(s).length, s).toBeGreaterThan(0)
    expect(screen.getAllByText('03.11')).toHaveLength(2) // venit + comenzi pe zi
    expect(screen.getByText('12,50 lei Venit')).toBeInTheDocument()
    expect(screen.getAllByText('12.5 Comenzi').length).toBe(2)
    const text = container.textContent ?? ''
    expect(text).toContain('Ore de vârf · ultimele 30 de zile')
    // Topul e pe PERIOADA aleasă (lotul C6c), nu pe tot istoricul.
    expect(text).toContain('Top produse · Ultimele 30 zile')
    expect(text).toContain('Performanță ospătar · total istoric')
    for (const s of ['Produs', 'Cant.', 'Introduse', 'Servite', 'Anonim', 'Ciorbă de burtă'])
      expect(screen.getByText(s), s).toBeInTheDocument()
  })

  it('AY2: fila în engleză, fără resturi românești', async () => {
    const { container } = render(tree('en', tab(nextId())))
    await screen.findByText('Revenue per day')
    expect(screen.getByText('Last 30 days')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '7 days' })).toBeInTheDocument()
    expect(screen.getByText('Average ticket')).toBeInTheDocument()
    expect(screen.getByText('Revenue per day')).toBeInTheDocument()
    expect(screen.getByText('Meal vouchers')).toBeInTheDocument()
    expect(screen.getAllByText('Waiter').length).toBe(2) // felia + antetul tabelului
    expect(screen.getAllByText('03/11')).toHaveLength(2)
    expect(screen.getByText('12.50 lei Revenue')).toBeInTheDocument()
    expect(screen.getByText('Anonymous')).toBeInTheDocument()
    // Banii: forma engleză a numărului, moneda rămâne leul.
    expect(screen.getByText('200.00 lei')).toBeInTheDocument()
    // Datele nu se traduc.
    expect(screen.getByText('Ciorbă de burtă')).toBeInTheDocument()
    expect(romanianLeftovers(nodeText(container), 'en')).toEqual([])
  })

  it('AY3: germana și franceza', async () => {
    const de = render(tree('de', tab(nextId())))
    await screen.findByText('Durchschnittsbon')
    expect(screen.getByText('Letzte 30 Tage')).toBeInTheDocument()
    expect(screen.getAllByText('03.11.')).toHaveLength(2)
    expect(screen.getByText('Durchschnittsbon')).toBeInTheDocument()
    expect(screen.getByText('Essensgutscheine')).toBeInTheDocument()
    expect(romanianLeftovers(nodeText(de.container), 'de')).toEqual([])
    de.unmount()
    const fr = render(tree('fr', tab(nextId())))
    await screen.findByText('Ticket moyen')
    expect(screen.getByText('30 derniers jours')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '14 jours' })).toBeInTheDocument()
    expect(screen.getByText('Ticket moyen')).toBeInTheDocument()
    expect(screen.getAllByText('03/11')).toHaveLength(2)
    expect(romanianLeftovers(nodeText(fr.container), 'fr')).toEqual([])
  })

  it('AY4: eroarea de încărcare — româna serverului, rezerva tradusă, retradusă la schimbarea limbii', async () => {
    const SERVER_RO = 'Statisticile nu sunt disponibile pentru acest restaurant.'
    h.result.mockImplementation((table: string) =>
      table === 'v_daily_orders' ? { data: null, error: { message: SERVER_RO, code: 'P0001' } } : DATA[table],
    )
    const ro = render(tree(null, tab(nextId())))
    expect(await screen.findByText(SERVER_RO)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Reîncearcă' })).toBeInTheDocument()
    ro.unmount()

    const id = nextId()
    const r = render(tree('en', tab(id)))
    expect(await screen.findByText('Couldn’t load the statistics')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument()
    expect(r.container.textContent).not.toContain(SERVER_RO)
    r.rerender(tree('de', tab(id)))
    expect(await screen.findByText('Die Statistiken konnten nicht geladen werden')).toBeInTheDocument()
    expect(screen.queryByText('Couldn’t load the statistics')).toBeNull()
    expect(r.container.textContent).not.toContain(SERVER_RO)
  })

  it('AY5: restaurantul din afara României, în franceză', async () => {
    const { container } = render(tree('fr', tab(nextId(), false)))
    expect(
      await screen.findByText(
        'Les statistiques d’encaissement reposent sur les données fiscales et ne sont disponibles que pour les restaurants situés en Roumanie.',
      ),
    ).toBeInTheDocument()
    expect(h.result).not.toHaveBeenCalled()
    expect(romanianLeftovers(nodeText(container), 'fr')).toEqual([])
    // Control în română: textul de dinainte.
    render(tree(null, tab(nextId(), false)))
    expect(
      screen.getByText(
        'Statisticile de încasări se bazează pe datele fiscale și sunt disponibile doar pentru restaurantele din România.',
      ),
    ).toBeInTheDocument()
  })

  it('XD10: fiecare zi a ferestrei pe grafic, cu 0 pe zilele fără comenzi', async () => {
    const { container } = render(tree(null, tab(nextId())))
    await screen.findByText('Venit pe zi')
    // Primul grafic e „Venit pe zi” (LineChart), al doilea „Comenzi pe zi”.
    const charts = [...container.querySelectorAll('[data-chart]')]
    expect(charts.length).toBeGreaterThanOrEqual(2)
    for (const chart of charts.slice(0, 2)) {
      const points = [...chart.querySelectorAll('span[data-day]')]
      expect(points.map((p) => p.textContent)).toHaveLength(30)
      expect(points[0]!.textContent).toBe('17.10')
      expect(points[29]!.textContent).toBe('15.11')
      // Ordinea e cronologică: 31.10 vine înaintea lui 01.11.
      const labels = points.map((p) => p.textContent)
      expect(labels.indexOf('31.10')).toBe(labels.indexOf('01.11') - 1)
      const withSales = points.filter((p) => p.getAttribute('data-revenue') !== '0')
      expect(withSales.map((p) => p.textContent)).toEqual(['03.11'])
      expect(withSales[0]!.getAttribute('data-revenue')).toBe('200')
    }
  })

  it('XP7: intervalul ales rămâne după demontarea filei; butoanele au aria-pressed', async () => {
    const user = userEvent.setup()
    const id = nextId()
    const first = render(tree(null, tab(id)))
    expect(await screen.findByText('Ultimele 30 zile')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '30 zile' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: '7 zile' })).toHaveAttribute('aria-pressed', 'false')
    await user.click(screen.getByRole('button', { name: '7 zile' }))
    expect(await screen.findByText('Ultimele 7 zile')).toBeInTheDocument()
    first.unmount()

    // Fila revenită (remontată) pornește de unde a rămas.
    render(tree(null, tab(id)))
    expect(await screen.findByText('Ultimele 7 zile')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '7 zile' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: '30 zile' })).toHaveAttribute('aria-pressed', 'false')
  })

  it('XR1: rezumatul și graficul au aceeași fereastră — ziua de mâine nu intră nicăieri', async () => {
    const base = DATA.v_daily_orders!.data[0] as Record<string, unknown>
    const day = (d: string, orders: number, lei: number): Record<string, unknown> => ({
      ...base,
      day: d,
      total_orders: orders,
      revenue: lei,
      qr_orders: 0,
      cash_revenue: lei,
      voucher_revenue: 0,
    })
    // 03.11 (4 comenzi, 200 lei), AZI (1, 50 lei) și ziua de MÂINE (5, 500 lei):
    // ceasul e fixat pe 15 nov, iar serverul a trecut de miezul nopții înaintea
    // citirii (sau ceasul dispozitivului e în urmă).
    const rows = [base, day('2026-11-15', 1, 50), day('2026-11-16', 5, 500)]
    // Serverul simulat aplică filtrele de interval pe `day` (comparație de
    // șiruri YYYY-MM-DD, ca pe o coloană `date`).
    const inRange = (r: Record<string, unknown>, range: readonly RangeFilter[]) =>
      range.every(([col, op, v]) =>
        op === 'gte' ? String(r[col]) >= String(v) : String(r[col]) <= String(v),
      )
    h.result.mockImplementation((table: string, range: readonly RangeFilter[]) =>
      table === 'v_daily_orders'
        ? { data: rows.filter((r) => inRange(r, range)), error: null }
        : (DATA[table] ?? { data: [], error: null }),
    )
    const { container } = render(tree(null, tab(nextId())))
    await screen.findByText('Venit pe zi')
    // Cardurile: 03.11 + azi (capătul de sus e inclus), fără ziua de mâine.
    expect(screen.getByText('250,00 lei')).toBeInTheDocument()
    expect(screen.queryByText('750,00 lei')).toBeNull()
    expect(screen.getByText('50,00 lei')).toBeInTheDocument() // bon mediu = 250 / 5
    // Graficul: aceeași fereastră, aceeași sumă; ultimul punct e azi.
    const chart = container.querySelectorAll('[data-chart]')[0]!
    const points = [...chart.querySelectorAll('span[data-day]')]
    expect(points).toHaveLength(30)
    expect(points[29]!.textContent).toBe('15.11')
    expect(points[29]!.getAttribute('data-revenue')).toBe('50')
    expect(points.reduce((s, p) => s + Number(p.getAttribute('data-revenue')), 0)).toBe(250)
  })

  it('AY8: banii în forma limbii personalului — carduri, tooltip-uri, tabele, axa de venit', async () => {
    const BIG: Record<string, { data: unknown[]; error: null }> = {
      ...DATA,
      v_daily_orders: {
        data: [
          {
            day: '2026-11-03',
            total_orders: 2,
            revenue: 2469,
            qr_orders: 0,
            cash_revenue: 2469,
            card_revenue: 0,
            voucher_revenue: 0,
            online_revenue: 0,
            other_revenue: 0,
          },
        ],
        error: null,
      },
      // Topul și bonul mediu vin din sursa unică din bază (mig 338, lotul C6c).
      get_top_products: {
        data: [
          { product_id: 'p-big', product_name: 'Platou', emoji: null, quantity: 3, order_count: 2, revenue: 1234.5 },
        ],
        error: null,
      },
      get_average_ticket: { data: [{ paid_orders: 2, revenue: 2469, avg_ticket: 1234.5 }], error: null },
      v_waiter_performance: {
        data: [{ user_id: 'u-anon', orders_entered: 3, orders_served: 2, revenue_collected: 10000 }],
        error: null,
      },
    }
    h.result.mockImplementation((table: string) => BIG[table] ?? { data: [], error: null })

    const ro = render(tree(null, tab(nextId())))
    expect(await screen.findByText('2.469,00 lei')).toBeInTheDocument() // card „Venit”
    expect(screen.getAllByText('1.234,50 lei')).toHaveLength(2) // bon mediu + venitul produsului
    expect(screen.getByText('10.000,00 lei')).toBeInTheDocument() // ospătarul
    expect(screen.getByText('12,50 lei Venit')).toBeInTheDocument() // tooltip venit pe zi
    expect(screen.getByText('12,50 lei')).toBeInTheDocument() // tooltip metodă de plată
    expect(screen.getByText('Y:1.500')).toBeInTheDocument() // gradația axei de venit
    const roText = ro.container.textContent ?? ''
    // Control pozitiv: nicio formă engleză / brută în română.
    for (const bad of ['2469', '1234.50', '1,234.50', '10000', '12.50 lei', 'Y:1,500'])
      expect(roText, bad).not.toContain(bad)
    ro.unmount()

    const en = render(tree('en', tab(nextId())))
    expect(await screen.findByText('2,469.00 lei')).toBeInTheDocument()
    expect(screen.getAllByText('1,234.50 lei')).toHaveLength(2)
    expect(screen.getByText('10,000.00 lei')).toBeInTheDocument()
    expect(screen.getByText('12.50 lei Revenue')).toBeInTheDocument()
    expect(screen.getByText('Y:1,500')).toBeInTheDocument()
    const enText = en.container.textContent ?? ''
    for (const bad of ['2469', '1.234,50', '12,50', 'Y:1.500']) expect(enText, bad).not.toContain(bad)
    en.unmount()

    const fr = render(tree('fr', tab(nextId())))
    // Antetul perioadei se vede și în timpul încărcării: întâi datele.
    await screen.findByText('Ticket moyen')
    expect(screen.getByText('30 derniers jours')).toBeInTheDocument()
    const frText = fr.container.textContent ?? ''
    // fr-FR: spațiu neîntrerupt (îngust) ca separator de mii, virgulă zecimală.
    expect(frText).toMatch(/2[\u202f\u00a0]469,00 lei/)
    expect(frText).toMatch(/1[\u202f\u00a0]234,50 lei/)
    expect(frText).not.toContain('1234.50')
    fr.unmount()

    // Bonul mediu fără comenzi rămâne „—”, nu „0,00 lei” sau „NaN lei”.
    const NO_SALES: Record<string, { data: unknown[]; error: null }> = {
      ...BIG,
      v_daily_orders: {
        data: [{ ...(BIG.v_daily_orders.data[0] as object), total_orders: 0, revenue: 0, cash_revenue: 0 }],
        error: null,
      },
      get_average_ticket: { data: [{ paid_orders: 0, revenue: 0, avg_ticket: null }], error: null },
    }
    h.result.mockImplementation((table: string) => NO_SALES[table] ?? { data: [], error: null })
    const zero = render(tree(null, tab(nextId())))
    expect(await screen.findByText('Bon mediu')).toBeInTheDocument()
    expect(zero.container.textContent).not.toContain('NaN')
    expect(screen.getByText('—')).toBeInTheDocument()
  })
})

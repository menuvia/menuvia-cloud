import { useState, useEffect, useCallback, useRef } from 'react'
import { supabase } from '../lib/supabase'
import { D, D_RAW } from '../lib/constants'
import { QueryError } from './PageLoader'
import { Icon } from './ui/Icon'
import { EmptyState } from './ui/EmptyState'
import { Skeleton } from './ui/Skeleton'
import { useIsMobile } from '../hooks/useIsMobile'
import { analyticsAccess } from '../lib/features'
import { DEFAULT_RESTAURANT_TZ, formatYmd, toRomaniaYMD, zonedDayRange } from '../lib/dates'
import { chartSeries, seriesPointLabel, seriesSpansYears, viewDayTotals } from '../lib/dailySeries'
import { ANALYTICS_CHOICE_KEY, defaultAnalyticsChoice, parseAnalyticsChoice } from '../lib/reportChoice'
import { useSessionChoice } from '../hooks/useSessionChoice'
import { fetchAverageTicket, fetchTopProducts, type TopProduct } from '../lib/salesReports'
import {
  ANALYTICS_LAST_DAYS,
  analyticsRange,
  type AnalyticsPeriod,
  type YmdRange,
} from '../lib/analyticsPeriod'
import {
  LineChart,
  Line,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  CartesianGrid,
  PieChart,
  Pie,
  Cell,
} from 'recharts'
import { useT } from '../i18n/useT'
import { useUiLang } from '../i18n/UiLangContext'
import { staffLocale } from '../i18n/format'
import { describeStaffError } from '../i18n/staffErrors'
import { analyticsNs } from '../i18n/ns/analytics'
import { commonNs } from '../i18n/ns/common'

interface Props {
  restaurantId: string
  plan: string
  // `fiscal_receipt.enabled` din features: false CUNOSCUT = restaurant din
  // afara RO (mig 296) — toate view-urile tab-ului au gate fiscal în date.
  // Absent/null = necunoscut → comportamentul de dinainte.
  fiscalEnabled?: boolean | null
}

const tt = {
  background: D.s2,
  border: `1px solid ${D.border}`,
  borderRadius: 8,
  fontSize: '0.8rem',
  color: D.t1,
}

function Stat({ label, value, color }: { label: string; value: string | number; color?: string }) {
  return (
    <div
      style={{
        background: D.s2,
        border: `1px solid ${D.border}`,
        borderRadius: 12,
        padding: '16px 18px',
      }}
    >
      <div
        style={{
          fontSize: '0.72rem',
          color: D.t3,
          textTransform: 'uppercase',
          letterSpacing: '0.05em',
          marginBottom: 6,
        }}
      >
        {label}
      </div>
      <div
        style={{
          fontFamily: 'Fraunces,serif',
          fontSize: '1.6rem',
          color: color || D.t1,
          fontWeight: 700,
        }}
      >
        {value ?? '—'}
      </div>
    </div>
  )
}

// Tabel de metrici cu colaps la carduri pe mobil. Pe desktop: antet + grid cu
// coloane fixe (ca înainte). Pe mobil: fiecare rând devine un card cu numele sus
// și metricile ca perechi etichetă/valoare — se citește fără scroll orizontal.
interface MetricCell {
  text: string
  accent?: boolean
}
function DataTable({
  headers,
  gridCols,
  rows,
  isMobile,
}: {
  headers: string[]
  gridCols: string
  rows: { name: string; cells: MetricCell[] }[]
  isMobile: boolean
}) {
  if (isMobile) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column' }}>
        {rows.map((r, i) => (
          <div
            key={i}
            style={{
              padding: '12px 16px',
              borderBottom: i < rows.length - 1 ? `1px solid ${D.border}` : 'none',
            }}
          >
            <div style={{ fontSize: '0.875rem', color: D.t1, fontWeight: 600, marginBottom: 8 }}>
              {r.name}
            </div>
            <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap' }}>
              {r.cells.map((c, j) => (
                <div key={j}>
                  <div
                    style={{
                      fontSize: '0.62rem',
                      color: D.t3,
                      textTransform: 'uppercase',
                      letterSpacing: '0.05em',
                      marginBottom: 2,
                    }}
                  >
                    {headers[j + 1]}
                  </div>
                  <div
                    style={{
                      fontSize: '0.85rem',
                      color: c.accent ? D.gold : D.t2,
                      fontWeight: c.accent ? 600 : 500,
                    }}
                  >
                    {c.text}
                  </div>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    )
  }
  return (
    <>
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: gridCols,
          padding: '8px 16px',
          background: D.s3,
          borderBottom: `1px solid ${D.border}`,
        }}
      >
        {headers.map((h) => (
          <div
            key={h}
            style={{
              fontSize: '0.7rem',
              color: D.t3,
              fontWeight: 500,
              textTransform: 'uppercase',
              letterSpacing: '0.05em',
            }}
          >
            {h}
          </div>
        ))}
      </div>
      {rows.map((r, i) => (
        <div
          key={i}
          style={{
            display: 'grid',
            gridTemplateColumns: gridCols,
            padding: '11px 16px',
            borderBottom: i < rows.length - 1 ? `1px solid ${D.border}` : 'none',
            alignItems: 'center',
          }}
        >
          <div style={{ fontSize: '0.875rem', color: D.t1, fontWeight: 500 }}>{r.name}</div>
          {r.cells.map((c, j) => (
            <div
              key={j}
              style={{
                fontSize: c.accent ? '0.875rem' : '0.8rem',
                color: c.accent ? D.gold : D.t2,
                fontWeight: c.accent ? 600 : 400,
              }}
            >
              {c.text}
            </div>
          ))}
        </div>
      ))}
    </>
  )
}

// Cache de sesiune (nivel de modul): tab-urile mari sunt lazy + se demontează
// la schimbare, deci re-vizitarea reface toate cele 5 query-uri. Analytics-ul pe
// 30 de zile nu se schimbă de la secundă la secundă → în fereastra TTL servim
// din cache și SĂRIM rețeaua. Cheia include intervalul de zile cerut (alt
// filtru = alt fetch; o fereastră care trece de miezul nopții = altă cheie), iar
// erorile NU se cache-uiesc (retry-ul reîncarcă). Persistă cât ține sesiunea de
// browser; la altă restaurantId cheia diferă, deci fără scurgeri cross-tenant.
type AnalyticsSnapshot = {
  daily: Record<string, unknown>[]
  products: TopProduct[]
  // true = topul e pe PERIOADA aleasă (`get_top_products`, mig 338); false =
  // rezerva pe `v_product_performance` (bază fără migrație, total istoric).
  productsInPeriod: boolean
  // Bonul mediu din definiția UNICĂ din bază (`get_average_ticket`, mig 338).
  avgTicket: number | null
  waiters: Record<string, unknown>[]
  hourly: Record<string, unknown>[]
  staffNames: Record<string, { full_name: string | null; email: string }>
  // Fereastra cerută (ziua românească), din care se construiește seria
  // graficului — fiecare zi, inclusiv cele fără comenzi (lotul C6a).
  dailyRange: YmdRange
}
const ANALYTICS_TTL_MS = 60_000

/** Cât de des se verifică trecerea miezului nopții românești (ms). */
const ANALYTICS_DAY_POLL_MS = 60_000

// Ziua românească de azi, REACTIVĂ (recenzie CodeRabbit pe #420): calculată o
// singură dată la randare, „Azi” lăsat deschis peste miezul nopții rămânea pe
// cifrele de IERI, fiindcă nimic din dependențele încărcării nu se schimba.
// Aceeași formă ca `useZonedTodayRange` (verificare periodică + la revenirea
// în prim-plan — un interval nu rulează cât timp tableta doarme), dar pe ziua
// ROMÂNEASCĂ, cum cere `v_daily_orders` (mig 267). Hook de modul, nu efect în
// componentă: clichetul AY6 caută primul `return` din corpul ei.
function useRomaniaTodayYmd(): string {
  const [ymd, setYmd] = useState(() => toRomaniaYMD(new Date()))
  useEffect(() => {
    const refresh = (): void => setYmd(toRomaniaYMD(new Date()))
    const onVisible = (): void => {
      if (document.visibilityState === 'visible') refresh()
    }
    refresh() // între prima randare și montarea efectului poate trece miezul nopții
    const id = setInterval(refresh, ANALYTICS_DAY_POLL_MS)
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', refresh)
    return () => {
      clearInterval(id)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('focus', refresh)
    }
  }, [])
  return ymd
}
const analyticsCache = new Map<string, { ts: number; data: AnalyticsSnapshot }>()

export default function AnalyticsTab({ restaurantId, plan, fiscalEnabled = null }: Props) {
  // Limba personalului (lotul L7): `analytics` + `common`, cerute SUS și
  // necondiționat — o singură suspendare la prima randare într-o limbă nouă.
  const ta = useT(analyticsNs)
  const tc = useT(commonNs)
  // Formatele urmează limba UTILIZATORULUI, nu `ta.lang` (clichetul LF din L6b).
  const { lang: uiLang } = useUiLang()
  const isMobile = useIsMobile()
  const [daily, setDaily] = useState<Record<string, unknown>[]>([])
  // Fereastra rândurilor din `daily` (NU cea de pe ecran, care se poate schimba
  // înainte să sosească datele noi).
  const [dailyRange, setDailyRange] = useState<YmdRange | null>(null)
  const [products, setProducts] = useState<TopProduct[]>([])
  const [productsInPeriod, setProductsInPeriod] = useState(true)
  const [avgTicket, setAvgTicket] = useState<number | null>(null)
  const [waiters, setWaiters] = useState<Record<string, unknown>[]>([])
  // Nume ospătari pe user_id — embed-ul profiles din view-ul agregat nu rezolvă
  // FK-ul, deci numele veneau „Anonim". Mapăm separat din restaurant_memberships
  // (același embed care funcționează în TeamManager), fără migrație/RLS nou.
  const [staffNames, setStaffNames] = useState<
    Record<string, { full_name: string | null; email: string }>
  >({})
  const [hourly, setHourly] = useState<Record<string, unknown>[]>([])
  const [loading, setLoading] = useState(true)
  // Eroarea de încărcare ținută ca DATĂ (cauza), tradusă la randare: o
  // schimbare de limbă cu eroarea pe ecran o retraduce.
  const [error, setError] = useState<{ cause: unknown } | null>(null)
  // Perioada (lotul C6b): „Azi”, ultimele 7/14/30 de zile sau un interval
  // ales — ca în Vânzări. Intervalul ales pornește pe ziua românească de azi.
  // Alegerea (perioada ȘI intervalul) supraviețuiește ieșirii din filă (lotul
  // C6a): fila e leneșă și se demontează la schimbarea filei, deci înainte
  // revenea mereu pe 30 de zile. `sessionStorage`, validat (lib/reportChoice.ts).
  const [choice, setChoice] = useSessionChoice(
    ANALYTICS_CHOICE_KEY,
    () => defaultAnalyticsChoice(toRomaniaYMD(new Date())),
    (raw) => parseAnalyticsChoice(raw, toRomaniaYMD(new Date())),
  )
  const { period, custom } = choice
  const setPeriod = (p: AnalyticsPeriod) => setChoice((c) => ({ ...c, period: p }))
  const setCustom = (f: (c: YmdRange) => YmdRange) => setChoice((c) => ({ ...c, custom: f(c.custom) }))
  // 'business' a fost eliminat din taxonomie (mig 062 → free/starter/growth/pro/enterprise).
  // Enterprise include tot Pro, deci ambele au acces.
  // analyticsAccess (lib/features.ts): pe RO identic cu `plan === 'pro' ||
  // plan === 'enterprise'`; în afara RO panourile (toate de încasări, cu gate
  // fiscal în view) nu se încarcă — altfel „Nicio comandă" ar minți.
  const access = analyticsAccess(plan, fiscalEnabled)
  const hasAccess = access === 'full'
  // Fereastra pe ziua ROMÂNEASCĂ (`day` din v_daily_orders e ziua românească
  // a comenzii, mig 267), ca șiruri YYYY-MM-DD comparate cu o coloană `date`
  // — înainte era ziua UTC a unui instant al browserului, deci între 00:00 și
  // 02:00/03:00 ora României fereastra pornea cu o zi mai devreme. Ambele
  // capete sunt INCLUSIVE și ambele se trimit: cu doar `gte`, „Azi” sau un
  // interval din trecut ar fi adus și zilele de după el (lotul C6b), iar o
  // cerere pornită înainte de miezul nopții și citită după (sau un ceas al
  // dispozitivului în urma serverului) aducea și ziua de mâine — în cardurile
  // de sus, dar nu și pe grafic (recenzia CodeRabbit pe #397).
  // Calculată la randare din ziua REACTIVĂ: la miezul nopții „Azi”/„N zile”
  // își mută capetele, deci `loadData` se schimbă, efectul cere fereastra nouă
  // și guard-ul de secvență aruncă răspunsul cererii vechi aflate în zbor. Un
  // interval ales din trecut are aceleași capete și nu se re-cere.
  const todayYmd = useRomaniaTodayYmd()
  const { from: rangeFrom, to: rangeTo } = analyticsRange(period, custom, todayYmd)

  // Guard de secvență (lotul C6b): cu intervalul ales, două schimbări rapide de
  // dată pornesc două cereri; răspunsul celei vechi, sosit al doilea, ar fi
  // pus cifrele altui interval sub eticheta celui de pe ecran.
  const loadSeqRef = useRef(0)
  const loadData = useCallback(async () => {
    if (!restaurantId || !hasAccess) return
    const seq = ++loadSeqRef.current
    const from = rangeFrom
    const to = rangeTo
    // Servire din cache-ul de sesiune dacă e proaspăt (fără spinner, fără rețea).
    const cacheKey = `${restaurantId}:${from}:${to}`
    const cached = analyticsCache.get(cacheKey)
    if (cached && Date.now() - cached.ts < ANALYTICS_TTL_MS) {
      setDaily(cached.data.daily)
      setDailyRange(cached.data.dailyRange)
      setProducts(cached.data.products)
      setProductsInPeriod(cached.data.productsInPeriod)
      setAvgTicket(cached.data.avgTicket)
      setWaiters(cached.data.waiters)
      setHourly(cached.data.hourly)
      setStaffNames(cached.data.staffNames)
      setError(null)
      setLoading(false)
      return
    }
    setLoading(true)
    setError(null)
    try {
      // Top produse + bon mediu din sursa unică din bază (mig 338, lotul C6c):
      // VÂNZĂRILE din perioadă (nu tot istoricul, nu comenzile deschise), cu
      // opțiuni/extra și reducerea de comandă; bonul mediu = venit încasat /
      // comenzi plătite, ACEEAȘI definiție ca în Vânzări. Granițele de zi sunt
      // ale zilei românești, ca `day` din `v_daily_orders`.
      const [d, top, avg, w, h, m] = await Promise.all([
        supabase
          .from('v_daily_orders')
          .select('*')
          .eq('restaurant_id', restaurantId)
          .gte('day', from)
          .lte('day', to)
          .order('day', { ascending: true }),
        fetchTopProducts(
          restaurantId,
          zonedDayRange(from, DEFAULT_RESTAURANT_TZ).from,
          zonedDayRange(to, DEFAULT_RESTAURANT_TZ).to,
          { limit: 10, sort: 'revenue' },
        ),
        fetchAverageTicket(restaurantId, from, to),
        supabase.from('v_waiter_performance').select('*').eq('restaurant_id', restaurantId),
        supabase.from('v_hourly_distribution').select('*').eq('restaurant_id', restaurantId),
        supabase
          .from('restaurant_memberships')
          .select('user_id, user:profiles(full_name,email)')
          .eq('restaurant_id', restaurantId),
      ])
      if (seq !== loadSeqRef.current) return
      // supabase-js NU aruncă pe eroare — fără verificare explicită, un blip
      // RLS/rețea colapsează tăcut totul la [] și pagina minte cu „Nicio comandă".
      // Aruncăm prima eroare găsită ca să activeze QueryError + Reîncearcă.
      for (const r of [d, w, h, m]) {
        if (r.error) throw r.error
      }
      // Bază fără mig 338 → rezerva pe view-ul vechi (total istoric).
      let topProducts = top
      if (!topProducts) {
        const p = await supabase
          .from('v_product_performance')
          .select('*')
          .eq('restaurant_id', restaurantId)
          .order('revenue', { ascending: false })
          .limit(10)
        if (p.error) throw p.error
        topProducts = ((p.data || []) as Record<string, unknown>[]).map((r) => ({
          productId: typeof r.product_id === 'string' ? r.product_id : null,
          name: String(r.product_name ?? ''),
          emoji: null,
          qty: Number(r.total_quantity || 0),
          orders: Number(r.order_appearances || 0),
          revenue: Number(r.revenue || 0),
        }))
      }
      if (seq !== loadSeqRef.current) return
      const inPeriod = top !== null
      setDaily(d.data || [])
      setDailyRange({ from, to })
      setProducts(topProducts)
      setProductsInPeriod(inPeriod)
      setAvgTicket(avg.avgTicket)
      setWaiters(w.data || [])
      setHourly(h.data || [])
      // Map user_id → nume (pentru tabelul „Performanță ospătar").
      const names: Record<string, { full_name: string | null; email: string }> = {}
      // supabase-js tipează embed-ul ca array, dar la runtime FK-ul to-one întoarce
      // un obiect (ca în TeamManager) — cast prin unknown + normalizare defensivă.
      for (const row of (m.data || []) as unknown as Array<{
        user_id: string
        user:
          | { full_name: string | null; email: string }
          | { full_name: string | null; email: string }[]
          | null
      }>) {
        const u = Array.isArray(row.user) ? row.user[0] : row.user
        if (u) names[row.user_id] = u
      }
      setStaffNames(names)
      // Populăm cache-ul de sesiune DOAR pe succes (erorile nu se cache-uiesc).
      analyticsCache.set(cacheKey, {
        ts: Date.now(),
        data: {
          daily: d.data || [],
          dailyRange: { from, to },
          products: topProducts,
          productsInPeriod: inPeriod,
          avgTicket: avg.avgTicket,
          waiters: w.data || [],
          hourly: h.data || [],
          staffNames: names,
        },
      })
    } catch (e: unknown) {
      if (seq !== loadSeqRef.current) return
      setError({ cause: e })
    }
    setLoading(false)
  }, [restaurantId, rangeFrom, rangeTo, hasAccess])

  useEffect(() => {
    loadData()
  }, [loadData])

  if (access === 'country_unavailable')
    return (
      <div>
        <div
          style={{
            background: D.s2,
            border: `1px solid ${D.border}`,
            borderRadius: 14,
            padding: '60px 20px',
            textAlign: 'center',
            color: D.t2,
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 12, color: D.gold }}>
            <Icon name="chart" size={32} />
          </div>
          <div>{ta.t('country_unavailable')}</div>
        </div>
      </div>
    )

  // Sub Fiscalizare fila nu există (NAV_GROUPS minTier 3), iar upsell-ul e unul
  // singur, pe Acasă (lotul P) — fără prompt de upgrade aici.
  if (!hasAccess) return null

  const totalOrders = daily.reduce((s, d) => s + Number(d.total_orders || 0), 0)
  const totalRevenue = daily.reduce((s, d) => s + Number(d.revenue || 0), 0)
  // „Bon mediu” NU se mai calculează aici (venit / TOATE comenzile create,
  // inclusiv cele deschise): vine din definiția unică din bază, ca în Vânzări.
  // Banii în forma limbii personalului, ca restul ecranelor staff (lotul M2):
  // „1.234,50 lei” în română, „1,234.50 lei” în engleză — nu `toFixed`, care
  // dădea „1234.50 lei” în orice limbă. Fila e doar fiscală (RO), deci moneda
  // e leul (implicitul lui `fmt.money`); sumă nevalidă → „—”.
  const money = (v: unknown): string => tc.fmt.money(Number(v ?? 0))
  const qrOrders = daily.reduce((s, d) => s + Number(d.qr_orders || 0), 0)
  const qrRate = totalOrders > 0 ? Math.round((qrOrders / totalOrders) * 100) : 0
  const cashRev = daily.reduce((s, d) => s + Number(d.cash_revenue || 0), 0)
  const cardRev = daily.reduce((s, d) => s + Number(d.card_revenue || 0), 0)
  // voucher_revenue apare abia în mig 232 — tolerant la coloana absentă
  // (frontend înaintea migrației): lipsă → 0 → felia nu se randează.
  const voucherRev = daily.reduce((s, d) => s + Number(d.voucher_revenue || 0), 0)
  // online_revenue apare în mig 263 (plăți online la masă) — la fel de tolerant.
  const onlineRev = daily.reduce((s, d) => s + Number(d.online_revenue || 0), 0)
  // other_revenue (mig 263): split cu metode MIXTE (comanda primește 'other')
  // + comenzi vechi fără metodă. Fără felia asta, suma feliilor era mai mică
  // decât venitul total și operatorul vedea bani „dispăruți".
  const otherRev = daily.reduce((s, d) => s + Number(d.other_revenue || 0), 0)

  // Ziua de pe axă în limba personalului (`staffLocale`: în română EXACT
  // „ro-RO”, ca înainte). `day` e o DATĂ fără oră (ziua românească, mig 267),
  // deci se formatează ca dată (`seriesPointLabel` → `formatYmd`), nu ca
  // instant pe fusul browserului — acolo, la vest de UTC, ieșea ziua de
  // DINAINTE (lotul G2b). Seria are FIECARE zi a ferestrei (lotul C6a):
  // `v_daily_orders` are rânduri doar pentru zilele cu comenzi, deci o zi
  // închisă dispărea, iar linia „Venit pe zi” trecea peste ea; acum e un 0.
  // Un interval ales mai lung de 62 de zile trece pe săptămâni, ca în Vânzări
  // (eticheta e prima zi, cu anul când intervalul trece peste un an), iar
  // titlurile o spun (C6BP13).
  // Cheile seriilor (`day`/`orders`) sunt interne recharts, nu text.
  const dayLocale = staffLocale(uiLang)
  const series = dailyRange
    ? chartSeries(dailyRange.from, dailyRange.to, viewDayTotals(daily, 'total_orders', 'revenue'))
    : null
  const weekly = series?.granularity === 'week'
  const labelWithYear = series != null && weekly && seriesSpansYears(series)
  const chartData = (series?.points ?? []).map((p) => ({
    day: seriesPointLabel(p, dayLocale, labelWithYear),
    orders: p.orders,
    revenue: p.revenue,
  }))
  const payPie = [
    { name: ta.t('method_cash'), value: cashRev, color: D.green },
    { name: ta.t('method_card'), value: cardRev, color: '#7EB8F7' },
    { name: ta.t('method_voucher'), value: voucherRev, color: D.goldL },
    { name: ta.t('method_online'), value: onlineRev, color: '#B08CF2' },
    { name: ta.t('method_other'), value: otherRev, color: D.t2 },
  ].filter((x) => x.value > 0)
  const srcPie = [
    { name: ta.t('src_qr'), value: qrOrders, color: D.gold },
    { name: ta.t('src_waiter'), value: totalOrders - qrOrders, color: D.t2 },
  ].filter((x) => x.value > 0)

  // Eticheta perioadei: intervalul cerut (normalizat exact ca în `loadData`),
  // cu datele formatate în limba personalului; ziua e o DATĂ fără oră.
  const fullDay = (ymd: string) => formatYmd(ymd, dayLocale, { day: '2-digit', month: '2-digit', year: 'numeric' })
  const periodLabel =
    period === 'today'
      ? ta.t('period_today')
      : period === 'custom'
        ? ta.t('period_range', { from: fullDay(rangeFrom), to: fullDay(rangeTo) })
        : ta.tp('period_last', period)
  const periodOptions: AnalyticsPeriod[] = ['today', ...ANALYTICS_LAST_DAYS, 'custom']
  const dateInput = {
    background: D.s3,
    border: `1px solid ${D.border}`,
    borderRadius: 7,
    padding: '6px 10px',
    minHeight: 40,
    color: D.t1,
    fontSize: '0.8rem',
    fontFamily: 'DM Sans,sans-serif',
  }

  // Antetul (eticheta + perioada) rămâne pe ecran și în timpul încărcării și
  // pe eroare: înainte dispărea cu scheletul, deci un câmp de dată din
  // intervalul ales s-ar fi demontat sub degetul omului la fiecare schimbare.
  const header = (
    <div
      style={{
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        marginBottom: 20,
        flexWrap: 'wrap',
        gap: 12,
      }}
    >
      <div>
        <p style={{ color: D.t2, fontSize: '0.78rem', marginTop: 3 }}>{periodLabel}</p>
      </div>
      <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', alignItems: 'center' }}>
        {periodOptions.map((p) => (
          <button
            key={String(p)}
            onClick={() => setPeriod(p)}
            aria-pressed={period === p}
            style={{
              padding: '6px 14px',
              // Touch target ≥44px, ca butoanele perioadei din Vânzări.
              minHeight: 44,
              borderRadius: 8,
              border: 'none',
              cursor: 'pointer',
              fontFamily: 'DM Sans,sans-serif',
              fontSize: '0.82rem',
              background: period === p ? D.goldA : D.s2,
              color: period === p ? D.goldL : D.t2,
            }}
          >
            {p === 'today' ? ta.t('btn_today') : p === 'custom' ? ta.t('btn_custom') : ta.tp('range_days', p)}
          </button>
        ))}
        {period === 'custom' && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <input
              type="date"
              aria-label={ta.t('date_from')}
              value={custom.from}
              max={custom.to}
              onChange={(e) => setCustom((c) => ({ ...c, from: e.target.value }))}
              style={dateInput}
            />
            <span style={{ color: D.t3, fontSize: 12 }}>→</span>
            <input
              type="date"
              aria-label={ta.t('date_to')}
              value={custom.to}
              min={custom.from}
              max={todayYmd}
              onChange={(e) => setCustom((c) => ({ ...c, to: e.target.value }))}
              style={dateInput}
            />
          </div>
        )}
      </div>
    </div>
  )

  return (
    <div>
      {header}

      {loading ? (
        <>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit,minmax(130px,1fr))',
              gap: 10,
              marginBottom: 20,
            }}
          >
            <Skeleton variant="card" count={4} />
          </div>
          <Skeleton variant="card" />
        </>
      ) : error ? (
        <QueryError
          message={describeStaffError(error.cause, tc, { fallback: ta.t('err_load') })}
          onRetry={loadData}
          retryLabel={tc.t('retry')}
        />
      ) : daily.length === 0 && (!productsInPeriod || products.length === 0) && avgTicket == null ? (
        // Gol DOAR când toate sursele sunt goale: zilele (v_daily_orders) se
        // grupează pe created_at, iar topul și bonul mediu pe paid_at — o
        // comandă creată ieri și plătită azi lasă „azi” fără zile, dar cu vânzări.
        <EmptyState
          icon="chart"
          title={ta.t('empty_title')}
          description={ta.t('empty_desc')}
        />
      ) : (
        <>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit,minmax(130px,1fr))',
              gap: 10,
              marginBottom: 20,
            }}
          >
            <Stat label={ta.t('stat_orders')} value={totalOrders} />
            <Stat label={ta.t('stat_revenue')} value={tc.fmt.money(totalRevenue)} color={D.gold} />
            <Stat label={ta.t('stat_avgTicket')} value={tc.fmt.money(avgTicket)} />
            <Stat label={ta.t('stat_qrRate')} value={`${qrRate}%`} />
          </div>

          {daily.length > 0 && (
            <>
              {/* Revenue chart */}
              <div
                style={{
                  fontSize: '0.875rem',
                  fontWeight: 600,
                  color: D.t1,
                  marginBottom: 10,
                  marginTop: 4,
                }}
              >
                {ta.t(weekly ? 'chart_revenueWeekly' : 'chart_revenue')}
              </div>
              <div
                style={{
                  background: D.s2,
                  border: `1px solid ${D.border}`,
                  borderRadius: 14,
                  padding: '20px 20px 12px',
                  marginBottom: 16,
                }}
              >
                <ResponsiveContainer width="100%" height={200}>
                  <LineChart data={chartData} margin={{ left: -20, right: 8 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke={D_RAW.border} vertical={false} />
                    <XAxis
                      dataKey="day"
                      tick={{ fill: D_RAW.t3, fontSize: 11 }}
                      axisLine={false}
                      tickLine={false}
                    />
                    <YAxis
                      tick={{ fill: D_RAW.t3, fontSize: 11 }}
                      axisLine={false}
                      tickLine={false}
                      tickFormatter={(v: unknown) => tc.fmt.amount(Number(v ?? 0), null, { whole: true })}
                    />
                    <Tooltip
                      contentStyle={tt}
                      formatter={(v: unknown) => [money(v), ta.t('series_revenue')]}
                    />
                    <Line
                      type="monotone"
                      dataKey="revenue"
                      stroke={D_RAW.gold}
                      strokeWidth={2.5}
                      dot={{ fill: D_RAW.gold, r: 3 }}
                    />
                  </LineChart>
                </ResponsiveContainer>
              </div>

              {/* Orders chart */}
              <div style={{ fontSize: '0.875rem', fontWeight: 600, color: D.t1, marginBottom: 10 }}>
                {ta.t(weekly ? 'chart_ordersWeekly' : 'chart_orders')}
              </div>
              <div
                style={{
                  background: D.s2,
                  border: `1px solid ${D.border}`,
                  borderRadius: 14,
                  padding: '20px 20px 12px',
                  marginBottom: 16,
                }}
              >
                <ResponsiveContainer width="100%" height={180}>
                  <BarChart data={chartData} margin={{ left: -20, right: 8 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke={D_RAW.border} vertical={false} />
                    <XAxis
                      dataKey="day"
                      tick={{ fill: D_RAW.t3, fontSize: 11 }}
                      axisLine={false}
                      tickLine={false}
                    />
                    <YAxis
                      tick={{ fill: D_RAW.t3, fontSize: 11 }}
                      axisLine={false}
                      tickLine={false}
                      allowDecimals={false}
                    />
                    <Tooltip
                      contentStyle={tt}
                      formatter={(v: unknown) => [String(v ?? ''), ta.t('series_orders')]}
                    />
                    <Bar dataKey="orders" fill={D_RAW.goldL} radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </>
          )}

          {/* Pie charts */}
          {(srcPie.length > 0 || payPie.length > 0) && (
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit,minmax(200px,1fr))',
                gap: 12,
                marginBottom: 16,
              }}
            >
              {srcPie.length > 0 && (
                <div
                  style={{
                    background: D.s2,
                    border: `1px solid ${D.border}`,
                    borderRadius: 14,
                    padding: '16px 20px',
                  }}
                >
                  <div style={{ fontSize: '0.8rem', color: D.t2, marginBottom: 8 }}>
                    {ta.t('pie_source')}
                  </div>
                  <ResponsiveContainer width="100%" height={160}>
                    <PieChart>
                      <Pie
                        data={srcPie}
                        cx="50%"
                        cy="50%"
                        outerRadius={55}
                        dataKey="value"
                        nameKey="name"
                        label={({ name, percent }: { name?: string; percent?: number }) =>
                          `${name ?? ''} ${((percent ?? 0) * 100).toFixed(0)}%`
                        }
                        labelLine={false}
                        fontSize={10}
                      >
                        {srcPie.map((e, i) => (
                          <Cell key={i} fill={e.color} />
                        ))}
                      </Pie>
                      <Tooltip contentStyle={tt} />
                    </PieChart>
                  </ResponsiveContainer>
                </div>
              )}
              {payPie.length > 0 && (
                <div
                  style={{
                    background: D.s2,
                    border: `1px solid ${D.border}`,
                    borderRadius: 14,
                    padding: '16px 20px',
                  }}
                >
                  <div style={{ fontSize: '0.8rem', color: D.t2, marginBottom: 8 }}>
                    {ta.t('pie_method')}
                  </div>
                  <ResponsiveContainer width="100%" height={160}>
                    <PieChart>
                      <Pie
                        data={payPie}
                        cx="50%"
                        cy="50%"
                        outerRadius={55}
                        dataKey="value"
                        nameKey="name"
                        label={({ name, percent }: { name?: string; percent?: number }) =>
                          `${name ?? ''} ${((percent ?? 0) * 100).toFixed(0)}%`
                        }
                        labelLine={false}
                        fontSize={10}
                      >
                        {payPie.map((e, i) => (
                          <Cell key={i} fill={e.color} />
                        ))}
                      </Pie>
                      <Tooltip
                        contentStyle={tt}
                        formatter={(v: unknown) => [money(v)]}
                      />
                    </PieChart>
                  </ResponsiveContainer>
                </div>
              )}
            </div>
          )}

          {/* Hourly */}
          {hourly.length > 0 && (
            <>
              <div style={{ fontSize: '0.875rem', fontWeight: 600, color: D.t1, marginBottom: 10 }}>
                {ta.t('hourly_title')}{' '}
                <span style={{ fontWeight: 400, color: D.t3 }}>{ta.t('hourly_sub')}</span>
              </div>
              <div
                style={{
                  background: D.s2,
                  border: `1px solid ${D.border}`,
                  borderRadius: 14,
                  padding: '20px 20px 12px',
                  marginBottom: 16,
                }}
              >
                <ResponsiveContainer width="100%" height={160}>
                  <BarChart
                    data={hourly.map((h) => ({
                      hour: `${h.hour}:00`,
                      orders: Number(h.order_count || 0),
                    }))}
                    margin={{ left: -20, right: 8 }}
                  >
                    <CartesianGrid strokeDasharray="3 3" stroke={D_RAW.border} vertical={false} />
                    <XAxis
                      dataKey="hour"
                      tick={{ fill: D_RAW.t3, fontSize: 10 }}
                      axisLine={false}
                      tickLine={false}
                    />
                    <YAxis
                      tick={{ fill: D_RAW.t3, fontSize: 10 }}
                      axisLine={false}
                      tickLine={false}
                      allowDecimals={false}
                    />
                    <Tooltip
                      contentStyle={tt}
                      formatter={(v: unknown) => [String(v ?? ''), ta.t('series_orders')]}
                    />
                    <Bar dataKey="orders" fill={D_RAW.amber} radius={[3, 3, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </>
          )}

          {/* Top products */}
          {products.length > 0 && (
            <>
              <div style={{ fontSize: '0.875rem', fontWeight: 600, color: D.t1, marginBottom: 10 }}>
                {ta.t('top_title')}{' '}
                <span style={{ fontWeight: 400, color: D.t3 }}>
                  {productsInPeriod ? ta.t('sub_period', { period: periodLabel }) : ta.t('sub_allTime')}
                </span>
              </div>
              <div
                style={{
                  background: D.s2,
                  border: `1px solid ${D.border}`,
                  borderRadius: 14,
                  overflow: 'hidden',
                  marginBottom: 16,
                }}
              >
                <DataTable
                  isMobile={isMobile}
                  gridCols="1fr 70px 70px 80px"
                  headers={[ta.t('col_product'), ta.t('col_qty'), ta.t('col_orders'), ta.t('col_revenue')]}
                  rows={products.map((p) => ({
                    name: p.name,
                    cells: [
                      { text: String(p.qty) },
                      { text: String(p.orders) },
                      { text: tc.fmt.money(p.revenue), accent: true },
                    ],
                  }))}
                />
              </div>
            </>
          )}

          {/* Waiters */}
          {waiters.length > 0 && (
            <>
              <div style={{ fontSize: '0.875rem', fontWeight: 600, color: D.t1, marginBottom: 10 }}>
                {ta.t('waiters_title')}{' '}
                <span style={{ fontWeight: 400, color: D.t3 }}>{ta.t('sub_allTime')}</span>
              </div>
              <div
                style={{
                  background: D.s2,
                  border: `1px solid ${D.border}`,
                  borderRadius: 14,
                  overflow: 'hidden',
                  marginBottom: 24,
                }}
              >
                <DataTable
                  isMobile={isMobile}
                  gridCols="1fr 80px 70px 100px"
                  headers={[ta.t('col_waiter'), ta.t('col_entered'), ta.t('col_served'), ta.t('col_revenue')]}
                  rows={waiters.map((w) => {
                    const p = staffNames[w.user_id as string] ?? null
                    return {
                      name: p?.full_name || p?.email || ta.t('anonymous'),
                      cells: [
                        { text: String(w.orders_entered as number) },
                        { text: String(w.orders_served as number) },
                        { text: money(w.revenue_collected || 0), accent: true },
                      ],
                    }
                  })}
                />
              </div>
            </>
          )}
        </>
      )}
    </div>
  )
}

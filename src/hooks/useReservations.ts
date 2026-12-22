import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { supabase } from '../lib/supabase'
import { pickAllowed } from '../lib/sanitize'
import { playSound } from '../lib/utils'
import {
  beginOptimisticWrite,
  buildStaleReservationsFilter,
  deferRereadIfInFlight,
  endOptimisticFlight,
  noteOptimisticSuccess,
  revertOptimisticRow,
  settleOptimisticWrite,
  startOptimisticFlight,
  startsWithinRange,
  type OptimisticFlights,
  type OptimisticLedger,
} from '../lib/reservations'
import { zeroRowsAsDenied } from '../lib/userMessages'
import { reservationDayRange, reservationPresets } from '../lib/reservationRanges'

/**
 * O scriere pe `reservations` refuzată de RLS NU întoarce eroare: PostgREST
 * răspunde 200 cu ZERO rânduri. Cât timp un cont nu putea VEDEA rândul nu
 * conta; din mig 339 fondatorul CITEȘTE rezervările (read-only) în
 * founder-view, deci vede și butoanele — fără numărarea rândurilor, „Confirmă"
 * ar fi arătat succes optimist pe un rând neatins. Aruncă un `Error` care
 * păstrează `code` (42501), ca `describeStaffError` să dea textul de drepturi
 * și în celelalte limbi. Întoarce `updated_at`-ul scris de server (sau `null`).
 */
async function updateReservationRow(
  id: string,
  patch: Record<string, unknown>,
): Promise<string | null> {
  const res = await supabase.from('reservations').update(patch).eq('id', id).select('updated_at')
  const denied = zeroRowsAsDenied(res)
  if (denied) throw Object.assign(new Error(denied.message), { code: denied.code })
  const at = (res.data as Array<{ updated_at?: unknown }> | null)?.[0]?.updated_at
  return typeof at === 'string' ? at : null
}

export type ReservationStatus =
  | 'pending'
  | 'confirmed'
  | 'seated'
  | 'completed'
  | 'cancelled'
  | 'no_show'
  | 'expired'

export type ReservationSource = 'public' | 'phone' | 'google' | 'widget' | 'walk_in' | 'dashboard'

export interface Reservation {
  id: string
  restaurant_id: string
  table_id: string | null
  customer_name: string
  customer_phone: string
  customer_email: string | null
  party_size: number
  special_requests: string | null
  starts_at: string
  ends_at: string
  status: ReservationStatus
  source: ReservationSource
  reminder_sent_at: string | null
  confirmation_code: string
  requested_zone: string | null
  created_at: string
  updated_at: string
  table?: { id: string; name: string; seats: number | null; zone: string | null } | null
}

export interface ReservationSettings {
  id: string
  restaurant_id: string
  open_days: number[]
  open_time: string
  close_time: string
  slot_interval: number
  reservation_duration: number
  min_advance_hours: number
  max_advance_days: number
  max_party_size: number
  auto_confirm: boolean
  reminder_hours_before: number
}

export interface DateRange {
  from: string
  to: string
}

const RESERVATION_SETTINGS_UPDATE_FIELDS = [
  'open_days',
  'open_time',
  'close_time',
  'slot_interval',
  'reservation_duration',
  'min_advance_hours',
  'max_advance_days',
  'max_party_size',
  'auto_confirm',
  'reminder_hours_before',
] as const satisfies readonly (keyof ReservationSettings)[]

export function useReservations(restaurantId: string | null, range: DateRange) {
  const [reservations, setReservations] = useState<Reservation[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // ID-urile rezervărilor cunoscute din primul fetch — evită playSound la
  // events de catch-up când socket-ul se conectează (replay events care
  // sunau ca rezervări noi pentru rezervări deja vizibile).
  const knownIdsRef = useRef<Set<string>>(new Set())
  // Guard de secvență: la schimbarea restaurantului/range-ului pot exista două
  // fetch-uri în zbor; fără token, răspunsul VECHI ar putea ateriza ultimul și
  // afișa rezervările altui restaurant/interval.
  const fetchSeqRef = useRef(0)
  // Scrierile optimiste în zbor, pe rând (vezi `beginOptimisticWrite`): cine
  // are voie să facă rollback și la ce valoare AUTORITARĂ. Orice valoare de la
  // server APLICATĂ pe rând (merge realtime, re-citire, fetch) invalidează
  // intrarea — în momentul aplicării, nu când e doar programată.
  const optimisticRef = useRef<OptimisticLedger<Reservation>>(new Map())
  // Câte scrieri sunt încă în zbor pe rând (NU se golește la valori
  // autoritare): un rollback peste alte scrieri în zbor cere re-citirea rândului
  // după ultima (vezi `endOptimisticFlight`).
  const flightsRef = useRef<OptimisticFlights>(new Map())
  const writeTokenRef = useRef(0)

  const fetchReservations = useCallback(async () => {
    if (!restaurantId) {
      setReservations([])
      knownIdsRef.current = new Set()
      return
    }
    const seq = ++fetchSeqRef.current
    setLoading(true)
    setError(null)
    const { data, error: e } = await supabase
      .from('reservations')
      .select('*, table:tables(id,name,seats,zone)')
      .eq('restaurant_id', restaurantId)
      .gte('starts_at', range.from)
      .lte('starts_at', range.to)
      .order('starts_at', { ascending: true })
    if (seq !== fetchSeqRef.current) return
    // Lista vine acum de la server: nicio scriere în zbor nu mai are ce restaura.
    optimisticRef.current.clear()
    if (e) {
      setError(e.message)
      setReservations([])
    } else {
      const rows = (data ?? []) as Reservation[]
      setReservations(rows)
      // Repopulează cache de ID-uri pe fiecare fetch (păstrează vechiul +
      // adaugă noile rezervări vizibile fără să facă sunet retroactiv).
      for (const r of rows) knownIdsRef.current.add(r.id)
    }
    setLoading(false)
  }, [restaurantId, range.from, range.to])

  useEffect(() => {
    void fetchReservations()
  }, [fetchReservations])

  // Ce citește handler-ul realtime: intervalul și fetch-ul CURENTE, prin ref-uri.
  // Canalul depinde DOAR de restaurant. Înainte depindea și de `fetchReservations`,
  // care se recreează la fiecare schimbare de interval (Azi → Mâine → Săptămâna),
  // deci fiecare clic dezabona și re-abona canalul — exact churn-ul pe care
  // comentariul de sub efect pretindea că-l evită; un eveniment sosit între
  // dezabonare și noul SUBSCRIBED se pierdea.
  const rangeRef = useRef<DateRange>({ from: range.from, to: range.to })
  const fetchRef = useRef(fetchReservations)
  useEffect(() => {
    rangeRef.current = { from: range.from, to: range.to }
    fetchRef.current = fetchReservations
  }, [range.from, range.to, fetchReservations])

  // Restaurantul CURENT și o generație bumpată la fiecare schimbare de
  // restaurant. O re-citire de rând (`rereadRow`) poate porni din afara canalului
  // realtime filtrat pe restaurant — la finalul ultimei scrieri în zbor sau la
  // re-rularea unei re-citiri amânate — iar fetch-ul ei e doar pe `id`. Fără
  // garda asta, o scriere pe rezervarea restaurantului X încheiată după comutarea
  // pe Y insera rândul lui X în lista lui Y, cu butoane funcționale (UW12).
  const restaurantRef = useRef<string | null>(restaurantId)
  const restaurantGenRef = useRef(0)
  useEffect(() => {
    restaurantRef.current = restaurantId
    restaurantGenRef.current += 1
    // Scrierile în zbor ale restaurantului vechi nu mai au ce restaura sau
    // re-citi în lista noului restaurant.
    optimisticRef.current.clear()
    flightsRef.current.clear()
  }, [restaurantId])

  // Re-citirea AUTORITARĂ a unui singur rând (cu join pe masă) și upsert
  // sortat. Folosită de handler-ul realtime (INSERT / UPDATE ne-mergeabil) și
  // după un rollback făcut peste alte scrieri în zbor (`endOptimisticFlight`).
  const rereadRow = useCallback((id: string) => {
    const gen = restaurantGenRef.current
    void supabase
      .from('reservations')
      .select('*, table:tables(id,name,seats,zone)')
      .eq('id', id)
      .maybeSingle()
      .then(({ data: fresh, error: fe }) => {
        // Între timp s-a comutat restaurantul: rezultatul aparține listei vechi.
        if (gen !== restaurantGenRef.current) return
        if (fe) {
          void fetchRef.current()
          return
        }
        // A pornit o scriere nouă pe rând cât citeam: rezultatul poate fi
        // dinaintea ei. Nu-l aplicăm; rândul se re-citește după ea.
        if (deferRereadIfInFlight(flightsRef.current, id)) return
        const { from, to } = rangeRef.current
        // Re-citirea e și ea autoritară (o scriere pornită între eveniment
        // și sosirea ei și-a luat linia de bază din rândul vechi).
        optimisticRef.current.delete(id)
        setReservations((prev) => {
          const without = prev.filter((r) => r.id !== id)
          const f = fresh as Reservation | null
          // Rând dispărut, al altui restaurant sau ieșit din fereastra curentă
          // → doar scoatere.
          // Fereastra se compară pe INSTANTE (`startsWithinRange`): PostgREST
          // dă `+00:00`, intervalul `.000Z` — ca șiruri, o rezervare fix la
          // începutul intervalului ieșea din listă (UW14).
          if (
            !f ||
            f.restaurant_id !== restaurantRef.current ||
            !startsWithinRange(f.starts_at, from, to)
          ) {
            return without
          }
          const next = [...without, f]
          next.sort((a, b) => Date.parse(a.starts_at) - Date.parse(b.starts_at))
          return next
        })
      })
  }, [])

  useEffect(() => {
    if (!restaurantId) return
    const ch = supabase
      .channel(`reservations:${restaurantId}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'reservations',
          filter: `restaurant_id=eq.${restaurantId}`,
        },
        (payload) => {
          // Dreptul la rollback al scrierilor în zbor se pierde abia când o
          // valoare autoritară e APLICATĂ pe rând (merge-ul de mai jos, re-citirea
          // aplicată în `rereadRow`, ștergerea rândului, refetch-ul integral) —
          // NU când evenimentul doar programează o re-citire: aceea poate fi
          // amânată de o scriere în zbor, iar un refuz sosit între timp n-ar mai
          // avea bază și cardul rămânea pe patch-ul optimist (UW15).
          // Sunet DOAR pentru rezervare cu adevărat nouă: INSERT și ID
          // necunoscut. Evită beep retroactiv pe replay/catch-up și pe
          // INSERT-uri care ne-au ajuns deja prin fetch.
          if (payload.eventType === 'INSERT') {
            const id = (payload.new as { id?: string } | null)?.id
            if (id && !knownIdsRef.current.has(id)) {
              knownIdsRef.current.add(id)
              playSound(880, 140)
            }
          }
          // OPT-5: merge INCREMENTAL în loc de refetch integral al range-ului
          // (SELECT + join tables) la FIECARE eveniment, per consumator montat.
          // UPDATE cu table_id neschimbat și rând deja în state → merge
          // in-place (payload-ul nu conține cheia `table`, join-ul rămâne
          // valid; starts_at nu se editează din UI → ordinea se păstrează).
          // INSERT / table_id schimbat / rând absent → fetch UN singur rând cu
          // join și upsert sortat. DELETE → scoatere locală. Orice formă
          // neașteptată cade pe refetch-ul integral (plasa de siguranță).
          if (payload.eventType === 'DELETE') {
            const id = (payload.old as { id?: string } | null)?.id
            if (id) {
              optimisticRef.current.delete(id)
              setReservations((prev) => prev.filter((r) => r.id !== id))
              return
            }
            void fetchRef.current()
            return
          }
          const row = payload.new as (Partial<Reservation> & { id?: string }) | null
          const id = row?.id
          if (!id) {
            void fetchRef.current()
            return
          }
          if (payload.eventType === 'UPDATE') {
            let merged = false
            setReservations((prev) => {
              const existing = prev.find((r) => r.id === id)
              if (existing && existing.table_id === (row.table_id ?? null)) {
                merged = true
                // Valoarea autoritară se aplică ACUM: invalidează proprietatea
                // chiar dacă e egală cu patch-ul optimist (UW8). Idempotent la
                // dubla invocare a actualizatorului (StrictMode).
                optimisticRef.current.delete(id)
                return prev.map((r) => (r.id === id ? { ...r, ...row } : r))
              }
              return prev
            })
            if (merged) return
          }
          // INSERT sau UPDATE ne-mergeabil → un singur rând cu join.
          rereadRow(id)
        },
      )
      .subscribe()
    return () => {
      void supabase.removeChannel(ch)
    }
  }, [restaurantId, rereadRow])

  // Scriere optimistă cu rollback pe rând. Doar scrierea care e ÎNCĂ
  // proprietara rândului (ultima pornită, fără valoare autoritară sosită între
  // timp) restaurează, iar restaurează linia de bază AUTORITARĂ din registru —
  // nu valoarea văzută la pornire, care putea fi patch-ul altei scrieri în zbor.
  // Eroarea ajunge mereu la apelant. Un rollback făcut cât alte scrieri pe rând
  // sunt încă în zbor lasă rezultatul lor fără loc de reconciliere: după ultima,
  // rândul se RE-CITEȘTE de la server (UW10), nu se ghicește. La fel orice
  // refuz pe un rând cu bază NESIGURĂ — re-citire realtime amânată (UW15) sau
  // succese suprapuse sosite în altă ordine decât commit-urile (UW16).
  // `local` = câmpuri arătate optimist dar NEtrimise (momentul așezării).
  const writeOptimistic = useCallback(
    async (id: string, patch: Partial<Reservation>, local: Partial<Reservation> = {}) => {
      const shown: Partial<Reservation> = { ...patch, ...local }
      const token = ++writeTokenRef.current
      // Registrul și numărătoarea sunt golite la comutarea restaurantului; o
      // scriere pornită înainte de comutare NU are voie să atingă intrările
      // create după (X→Y→X: ar decrementa numărătoarea unei scrieri noi pe
      // același rând și re-citirea ei n-ar mai fi amânată, UW13).
      const gen = restaurantGenRef.current
      startOptimisticFlight(flightsRef.current, id)
      beginOptimisticWrite(
        optimisticRef.current,
        reservations.find((r) => r.id === id),
        shown,
        token,
      )
      setReservations((p) => p.map((r) => (r.id === id ? { ...r, ...shown } : r)))
      let serverAt: string | null
      try {
        serverAt = await updateReservationRow(id, patch)
      } catch (e) {
        if (gen !== restaurantGenRef.current) throw e
        const base = settleOptimisticWrite(optimisticRef.current, id, token, shown, false)
        if (base) setReservations((p) => revertOptimisticRow(p, id, base, shown))
        if (endOptimisticFlight(flightsRef.current, id, base !== null)) rereadRow(id)
        throw e
      }
      if (gen !== restaurantGenRef.current) return
      // Ora serverului se pune doar cât scrierea e proprietara rândului: după o
      // valoare autoritară sau o scriere mai nouă, răspunsul ei e deja vechi.
      const owner = optimisticRef.current.get(id)?.token === token
      settleOptimisticWrite(optimisticRef.current, id, token, shown, true)
      if (owner && serverAt !== null) {
        const at = serverAt
        setReservations((p) => p.map((r) => (r.id === id ? { ...r, updated_at: at } : r)))
      }
      // Un succes peste alte scrieri în zbor a mutat baza în ordinea
      // RĂSPUNSURILOR: un refuz ulterior re-citește rândul (UW16).
      noteOptimisticSuccess(flightsRef.current, id)
      if (endOptimisticFlight(flightsRef.current, id, false)) rereadRow(id)
    },
    [reservations, rereadRow],
  )

  const updateStatus = useCallback(
    (id: string, status: ReservationStatus) => writeOptimistic(id, { status }),
    [writeOptimistic],
  )

  const assignTable = useCallback(
    async (id: string, tableId: string | null) => {
      await updateReservationRow(id, { table_id: tableId })
      await fetchReservations()
    },
    [fetchReservations],
  )

  // Combinat: alocă masa + marchează seated într-un singur update (evită
  // 2 round-trips și starea intermediară). Folosit de ospătar la sosire.
  // `tableId` e OBLIGATORIU non-null la apel — semantica „seated" cere masă;
  // caller-ul (WaiterPage) blochează butonul când nu există masă selectată.
  const seat = useCallback(
    async (id: string, tableId: string) => {
      if (!tableId) throw new Error('Masă obligatorie pentru a marca rezervarea ca așezată')
      // `updated_at` = momentul așezării pentru panoul „Stadiu mese”
      // (`boardReservationsByTable`, 30 min de grație). Trigger-ul din mig 057
      // îl scrie în DB, dar fără el în starea locală panoul ar citi ora ultimei
      // editări (ex. 09:00) și ar arăta masa „Liberă” până la realtime
      // (recenzie CodeRabbit pe #419): optimist ora clientului (doar local, nu
      // se trimite), apoi cea a serverului, întoarsă de UPDATE. Un refuz readuce
      // și `updated_at`-ul de dinainte (e în patch-ul din registru).
      await writeOptimistic(
        id,
        { status: 'seated', table_id: tableId },
        { updated_at: new Date().toISOString() },
      )
    },
    [writeOptimistic],
  )

  return {
    reservations,
    loading,
    error,
    refetch: fetchReservations,
    updateStatus,
    assignTable,
    seat,
  }
}

/**
 * Rezervările „nerezolvate din trecut" (mig 289), fără filtru pe intervalul
 * listei principale (`pending` fără limită inferioară; `expired` doar ultimele
 * 7 zile — vezi `buildStaleReservationsFilter`): până la
 * `expired`, un `pending` rămas în urmă era invizibil — lista filtrează pe
 * interval. `reloadKey` reîncarcă la fiecare schimbare a listei principale
 * (realtime), ca o rezervare tratată să iasă și de aici.
 */
export function useStaleReservations(restaurantId: string | null, reloadKey: unknown) {
  const [rows, setRows] = useState<Reservation[]>([])
  const [error, setError] = useState<string | null>(null)
  const seqRef = useRef(0)

  const load = useCallback(async () => {
    if (!restaurantId) {
      setRows([])
      return
    }
    const seq = ++seqRef.current
    const { data, error: e } = await supabase
      .from('reservations')
      .select('*, table:tables(id,name,seats,zone)')
      .eq('restaurant_id', restaurantId)
      .or(buildStaleReservationsFilter(new Date()))
      .order('starts_at', { ascending: false })
      .limit(100)
    if (seq !== seqRef.current) return
    if (e) {
      // Secțiunea e un plus: pe eroare nu golim UI-ul principal, doar ascundem secțiunea.
      setError(e.message)
      setRows([])
      return
    }
    setError(null)
    setRows((data ?? []) as Reservation[])
  }, [restaurantId])

  useEffect(() => {
    void load()
    // `reloadKey` e dependență intenționat (vezi docstring); nu e citit în corp.
  }, [load, reloadKey])

  return { rows, error, refetch: load }
}

export function useReservationSettings(restaurantId: string | null) {
  const [settings, setSettings] = useState<ReservationSettings | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const fetchSettings = useCallback(async () => {
    if (!restaurantId) {
      setSettings(null)
      return
    }
    setLoading(true)
    setError(null)
    const { data, error: e } = await supabase
      .from('reservation_settings')
      .select('*')
      .eq('restaurant_id', restaurantId)
      .single()
    if (e) {
      setError(e.message)
      setSettings(null)
    } else {
      setSettings(data as ReservationSettings)
    }
    setLoading(false)
  }, [restaurantId])

  useEffect(() => {
    void fetchSettings()
  }, [fetchSettings])

  const save = useCallback(
    async (patch: Partial<ReservationSettings>) => {
      if (!restaurantId) return
      const clean = pickAllowed(patch, RESERVATION_SETTINGS_UPDATE_FIELDS)
      const { data, error: e } = await supabase
        .from('reservation_settings')
        .update(clean)
        .eq('restaurant_id', restaurantId)
        .select()
        .single()
      if (e) throw new Error(e.message)
      setSettings(data as ReservationSettings)
    },
    [restaurantId],
  )

  return { settings, loading, error, save, refetch: fetchSettings }
}

// Intervalele filei (Azi / Mâine / Săptămâna / o zi aleasă) în fusul
// OPERAȚIONAL al localului (`restaurantTimeZone`, lotul G2b) — logica pură e în
// lib/reservationRanges.ts. Lucrează pe zile YYYY-MM-DD, nu pe calendarul
// dispozitivului: „mâine” e ziua calendaristică următoare, nu „acum + 24 h”.
export function useDateRange(timeZone: string) {
  const [range, setRange] = useState<DateRange>(() => reservationPresets(timeZone).today)
  const setToday = useCallback(() => setRange(reservationPresets(timeZone).today), [timeZone])
  const setTomorrow = useCallback(() => setRange(reservationPresets(timeZone).tomorrow), [timeZone])
  const setWeek = useCallback(() => setRange(reservationPresets(timeZone).week), [timeZone])
  const setSpecificDate = useCallback(
    (ymd: string) => setRange(reservationDayRange(ymd, timeZone)),
    [timeZone],
  )
  // Alt fus (alt restaurant în același tab montat) → intervalul revine pe „azi”
  // în noul fus; la montare starea inițială e deja corectă.
  const mountedTz = useRef(timeZone)
  useEffect(() => {
    if (mountedTz.current === timeZone) return
    mountedTz.current = timeZone
    setRange(reservationPresets(timeZone).today)
  }, [timeZone])
  return useMemo(
    () => ({ range, setToday, setTomorrow, setWeek, setSpecificDate, setRange }),
    [range, setToday, setTomorrow, setWeek, setSpecificDate],
  )
}

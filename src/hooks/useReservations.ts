import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { supabase } from '../lib/supabase'
import { pickAllowed } from '../lib/sanitize'
import { playSound } from '../lib/utils'
import { buildStaleReservationsFilter, seatReservationOnTable } from '../lib/reservations'
import { reservationDayRange, reservationPresets } from '../lib/reservationRanges'
import { NON_BLOCKING_RESERVATION_STATUSES } from '../lib/waiterReservations'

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

/**
 * Momentul de START al rezervării cade în intervalul `[from, to]` — comparat pe
 * INSTANTE, nu pe șiruri. Intervalul vine din `toISOString()`
 * (`2026-07-19T21:00:00.000Z`), iar PostgREST întoarce `timestamptz` ca
 * `2026-07-19T21:00:00+00:00`: la secunde egale `+` (0x2B) < `.` (0x2E), deci
 * o rezervare care începe EXACT la miezul nopții locale (slotul 00:00 al unui
 * local cu program peste noapte, mig 201/241) ieșea lexicografic ÎNAINTEA lui
 * `from` și dispărea din listă. Un șir neparsabil păstrează comparația veche.
 */
export function startsWithinRange(startsAt: string, range: DateRange): boolean {
  const t = Date.parse(startsAt)
  const from = Date.parse(range.from)
  const to = Date.parse(range.to)
  if (Number.isNaN(t) || Number.isNaN(from) || Number.isNaN(to)) {
    return !(startsAt < range.from || startsAt > range.to)
  }
  return t >= from && t <= to
}

/** Ordinea listei după momentul de start, pe instante (aceeași capcană de format). */
function byStartsAt(a: Reservation, b: Reservation): number {
  const d = Date.parse(a.starts_at) - Date.parse(b.starts_at)
  return Number.isNaN(d) || d === 0 ? a.starts_at.localeCompare(b.starts_at) : d
}

/**
 * Reconcilierea unui fetch integral cu evenimentele realtime sosite cât era în
 * zbor. `fetchSeqRef` ordonează fetch-urile între ele, NU și față de realtime:
 * un răspuns citit ÎNAINTEA unui eveniment (B `confirmed`) și livrat DUPĂ el
 * (B `no_show` deja în listă) ar fi readus B la `confirmed`, iar harta de
 * conflicte ar fi blocat din nou masa eliberată. Rândurile atinse de realtime
 * după pornirea fetch-ului păstrează starea CURENTĂ (sau lipsa ei — un DELETE
 * nu se învie; un INSERT/UPDATE cu re-citire în zbor se așază când sosește
 * re-citirea); restul vin din răspuns. „Atins” include și scrierile LOCALE
 * optimiste (patch, rollback, re-citire după așezare — `markTouched`, USR9).
 */
export function reconcileFetchedReservations(
  fetched: Reservation[],
  current: Reservation[],
  touchedIds: ReadonlySet<string>,
  range: DateRange,
  restaurantId: string,
): Reservation[] {
  if (touchedIds.size === 0) return fetched
  const out = fetched.filter((r) => !touchedIds.has(r.id))
  for (const r of current) {
    if (!touchedIds.has(r.id)) continue
    if (r.restaurant_id !== restaurantId) continue
    if (!startsWithinRange(r.starts_at, range)) continue
    out.push(r)
  }
  out.sort(byStartsAt)
  return out
}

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
  // Epoca realtime: fiecare eveniment o incrementează și notează id-ul atins.
  // Un fetch integral reține epoca de la pornire; la sosire, rândurile atinse
  // DUPĂ ea nu se rescriu din răspunsul (posibil) mai vechi decât evenimentul.
  const rtEpochRef = useRef(0)
  const rtTouchedRef = useRef<Map<string, number>>(new Map())
  // Orice scriere LOCALĂ pe un rând (patch optimist, rollback, re-citire după
  // așezare) e tratată exact ca un eveniment realtime: un fetch integral pornit
  // ÎNAINTEA ei și livrat DUPĂ ea nu are voie s-o rescrie cu starea veche
  // (ospătarul marca A `completed`, răspunsul vechi îl readucea la `confirmed`).
  // Un fetch pornit DUPĂ scriere are epoca ≥ notația, deci aplică serverul.
  const markTouched = useCallback((id: string) => {
    rtEpochRef.current += 1
    rtTouchedRef.current.set(id, rtEpochRef.current)
  }, [])
  // INVARIANT (clichet USR10): TOATE scrierile listei trec prin
  // `commitReservations` — `setReservations` se cheamă DOAR în corpul lui.
  // Lista CEA MAI RECENTĂ cerută, sincronizată ODATĂ cu fiecare scriere (nu
  // printr-un efect după commit): handler-ul realtime decide „merge in-place
  // sau re-citire” pe ea. Un ref sincronizat din efect putea fi în urmă cu o
  // scriere încă necomisă (ex. patch-ul optimist al așezării); decizia luată
  // pe lista veche, refuzată apoi de updater, ARUNCA evenimentul până la
  // următorul refetch.
  const reservationsRef = useRef<Reservation[]>(reservations)
  const commitReservations = useCallback(
    (next: Reservation[] | ((prev: Reservation[]) => Reservation[])) => {
      const value = typeof next === 'function' ? next(reservationsRef.current) : next
      reservationsRef.current = value
      setReservations(value)
    },
    [],
  )

  const fetchReservations = useCallback(async () => {
    if (!restaurantId) {
      commitReservations([])
      knownIdsRef.current = new Set()
      return
    }
    const seq = ++fetchSeqRef.current
    const epoch = rtEpochRef.current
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
    if (e) {
      setError(e.message)
      commitReservations([])
    } else {
      const rows = (data ?? []) as Reservation[]
      const touched = new Set<string>()
      for (const [id, at] of rtTouchedRef.current) if (at > epoch) touched.add(id)
      const fetchedRange: DateRange = { from: range.from, to: range.to }
      commitReservations((prev) =>
        reconcileFetchedReservations(rows, prev, touched, fetchedRange, restaurantId),
      )
      // Fetch-ul aplicat e cel mai nou (garda de secvență): orice fetch viitor
      // pornește cu o epocă ≥ cea curentă, deci notațiile de până acum nu mai
      // contează pentru nimeni.
      rtTouchedRef.current.clear()
      // Repopulează cache de ID-uri pe fiecare fetch (păstrează vechiul +
      // adaugă noile rezervări vizibile fără să facă sunet retroactiv).
      for (const r of rows) knownIdsRef.current.add(r.id)
    }
    setLoading(false)
  }, [restaurantId, range.from, range.to, commitReservations])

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
          // Epoca realtime (vezi `reconcileFetchedReservations`).
          const touchedId =
            (payload.new as { id?: string } | null)?.id ??
            (payload.old as { id?: string } | null)?.id
          if (touchedId) markTouched(touchedId)
          else rtEpochRef.current += 1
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
              commitReservations((prev) => prev.filter((r) => r.id !== id))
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
            // Decizia „merge in-place sau re-citire” se ia pe lista CEA MAI
            // RECENTĂ (ref sincronizat la fiecare scriere, vezi
            // `commitReservations`), NU dintr-un efect secundar al updater-ului
            // (React îl poate amâna; USR2/USR3) și nici pe lista comisă (în
            // urmă cu o scriere necomisă → evenimentul era aruncat, USR8).
            // Merge-ul se calculează pe ACEEAȘI listă, deci nu mai există o
            // ramură în care updater-ul refuză și evenimentul se pierde.
            const existing = reservationsRef.current.find((r) => r.id === id)
            if (existing && existing.table_id === (row.table_id ?? null)) {
              commitReservations((prev) => prev.map((r) => (r.id === id ? { ...r, ...row } : r)))
              return
            }
          }
          // INSERT sau UPDATE ne-mergeabil → un singur rând cu join.
          void supabase
            .from('reservations')
            .select('*, table:tables(id,name,seats,zone)')
            .eq('id', id)
            .maybeSingle()
            .then(({ data: fresh, error: fe }) => {
              if (fe) {
                void fetchRef.current()
                return
              }
              const { from, to } = rangeRef.current
              commitReservations((prev) => {
                const without = prev.filter((r) => r.id !== id)
                const f = fresh as Reservation | null
                // Rând dispărut sau ieșit din fereastra curentă → doar scoatere.
                if (!f || !startsWithinRange(f.starts_at, { from, to })) {
                  return without
                }
                const next = [...without, f]
                next.sort(byStartsAt)
                return next
              })
            })
        },
      )
      .subscribe()
    return () => {
      void supabase.removeChannel(ch)
    }
  }, [restaurantId, commitReservations, markTouched])

  // Rollback-ul unei acțiuni optimiste readuce DOAR rândul atins, pe lista
  // CURENTĂ — nu un instantaneu al întregii liste. Altfel, un eșec ar șterge
  // actualizările sosite între timp pe ALTE rânduri (ex. B marcat `no_show`
  // prin realtime revenea la `confirmed` și îi bloca masa în selectorul de
  // așezare până la reload).
  const restoreRow = useCallback((before: Reservation | undefined) => {
    if (!before) return
    markTouched(before.id)
    commitReservations((p) => p.map((r) => (r.id === before.id ? before : r)))
  }, [commitReservations, markTouched])

  // Re-citește UN rând cu join-ul de masă și îl pune în listă (sau îl scoate,
  // dacă a ieșit din interval). Folosit după o așezare reușită: patch-ul
  // optimist a schimbat deja `table_id`, deci merge-ul realtime ar vedea
  // același id și ar păstra `table` (numele) mesei VECHI.
  const reloadRow = useCallback(async (id: string): Promise<void> => {
    const { data: fresh, error: fe } = await supabase
      .from('reservations')
      .select('*, table:tables(id,name,seats,zone)')
      .eq('id', id)
      .maybeSingle()
    if (fe) {
      await fetchRef.current()
      return
    }
    const { from, to } = rangeRef.current
    markTouched(id)
    commitReservations((prev) => {
      const f = fresh as Reservation | null
      if (!f || !startsWithinRange(f.starts_at, { from, to })) return prev.filter((r) => r.id !== id)
      return prev.map((r) => (r.id === id ? f : r))
    })
  }, [commitReservations, markTouched])

  const updateStatus = useCallback(
    async (id: string, status: ReservationStatus) => {
      const before = reservations.find((r) => r.id === id)
      markTouched(id)
      commitReservations((p) => p.map((r) => (r.id === id ? { ...r, status } : r)))
      const { error: e } = await supabase.from('reservations').update({ status }).eq('id', id)
      if (e) {
        restoreRow(before)
        throw new Error(e.message)
      }
    },
    [reservations, restoreRow, commitReservations, markTouched],
  )

  const assignTable = useCallback(
    async (id: string, tableId: string | null) => {
      const { error: e } = await supabase
        .from('reservations')
        .update({ table_id: tableId })
        .eq('id', id)
      if (e) throw new Error(e.message)
      await fetchReservations()
    },
    [fetchReservations],
  )

  // Combinat: alocă masa + marchează seated într-un singur apel (evită
  // 2 round-trips și starea intermediară). Folosit de ospătar la sosire.
  // `tableId` e OBLIGATORIU non-null la apel — semantica „seated" cere masă;
  // caller-ul (WaiterPage) blochează butonul când nu există masă selectată.
  const seat = useCallback(
    async (id: string, tableId: string) => {
      if (!tableId) throw new Error('Masă obligatorie pentru a marca rezervarea ca așezată')
      const before = reservations.find((r) => r.id === id)
      // Masă schimbată → numele joinat al mesei vechi nu mai e valabil; până la
      // re-citire rândul arată „fără masă”, nu numele mesei greșite.
      markTouched(id)
      commitReservations((p) =>
        p.map((r) =>
          r.id === id
            ? {
                ...r,
                status: 'seated' as ReservationStatus,
                table_id: tableId,
                table: r.table_id === tableId ? r.table : null,
              }
            : r,
        ),
      )
      try {
        // Mig 343: RPC-ul `seat_reservation` (ospătarul poate alege masa);
        // eroarea păstrează `hint`-ul, pe care WaiterPage îl traduce.
        await seatReservationOnTable(id, tableId)
      } catch (e: unknown) {
        restoreRow(before)
        // Reconciliere cu datele autoritare (serverul poate fi schimbat
        // rândul între timp; realtime-ul poate fi ratat evenimentul).
        void fetchRef.current()
        throw e
      }
      // Succes: numele mesei noi vine din join, nu din evenimentul realtime.
      // O re-citire eșuată nu transformă o așezare reușită într-un eșec.
      try {
        await reloadRow(id)
      } catch {
        void fetchRef.current()
      }
    },
    [reservations, restoreRow, reloadRow, commitReservations, markTouched],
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

/**
 * Rândurile care pot ocupa o masă în fereastra `[from, to)` dar NU sunt în
 * lista zilei (care filtrează pe `starts_at` în ziua afișată): rezervarea de
 * ieri 23:30–01:00 la un local deschis peste noapte, sau cea de mâine 00:15
 * care se suprapune cu una de azi 23:30. Folosite DOAR pentru harta de
 * conflicte a selectorului de masă (mig 343); lista afișată rămâne neatinsă.
 * Filtrul de status oglindește EXCLUDE-ul 121/289 (cancelled/no_show/expired
 * eliberează masa). Serverul rămâne autoritatea (`table_unavailable`).
 * `window` null → nicio interogare. `reloadKey` = lista zilei (realtime).
 */
export function useSeatConflictRows(
  restaurantId: string | null,
  window: DateRange | null,
  reloadKey: unknown,
) {
  const [rows, setRows] = useState<Reservation[]>([])
  const seqRef = useRef(0)
  const from = window?.from ?? null
  const to = window?.to ?? null

  const load = useCallback(async () => {
    const seq = ++seqRef.current
    if (!restaurantId || !from || !to) {
      setRows([])
      return
    }
    const { data, error: e } = await supabase
      .from('reservations')
      .select('*, table:tables(id,name,seats,zone)')
      .eq('restaurant_id', restaurantId)
      .not('table_id', 'is', null)
      .not('status', 'in', `(${NON_BLOCKING_RESERVATION_STATUSES.join(',')})`)
      .lt('starts_at', to)
      .gt('ends_at', from)
    if (seq !== seqRef.current) return
    // Pe eroare harta rămâne pe lista zilei (comportamentul de dinainte).
    setRows(e ? [] : ((data ?? []) as Reservation[]))
  }, [restaurantId, from, to])

  useEffect(() => {
    void load()
    // `reloadKey` e dependență intenționat (vezi docstring); nu e citit în corp.
  }, [load, reloadKey])

  return rows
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

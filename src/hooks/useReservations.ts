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
  seatReservationOnTable,
  settleOptimisticWrite,
  startOptimisticFlight,
  startsWithinRange,
  type OptimisticFlights,
  type OptimisticLedger,
} from '../lib/reservations'
import { zeroRowsAsDenied } from '../lib/userMessages'
import { reservationDayRange, reservationPresets } from '../lib/reservationRanges'
import { NON_BLOCKING_RESERVATION_STATUSES } from '../lib/waiterReservations'

/**
 * O scriere pe `reservations` refuzată de RLS NU întoarce eroare: PostgREST
 * răspunde 200 cu ZERO rânduri. Cât timp un cont nu putea VEDEA rândul nu
 * conta; din mig 339 fondatorul CITEȘTE rezervările (read-only) în
 * founder-view, deci vede și butoanele — fără numărarea rândurilor, „Confirmă"
 * ar fi arătat succes optimist pe un rând neatins. Aruncă un `Error` care
 * păstrează `code` (42501), ca `describeStaffError` să dea textul de drepturi
 * și în celelalte limbi.
 */
async function updateReservationRow(id: string, patch: Record<string, unknown>): Promise<void> {
  const denied = zeroRowsAsDenied(
    await supabase.from('reservations').update(patch).eq('id', id).select('id'),
  )
  if (denied) throw Object.assign(new Error(denied.message), { code: denied.code })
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

/** Ordinea listei după momentul de start, pe INSTANTE (PostgREST dă `+00:00`,
 *  intervalul `.000Z` — ca șiruri, ordinea și granița de zi greșeau). */
function byStartsAt(a: Reservation, b: Reservation): number {
  const d = Date.parse(a.starts_at) - Date.parse(b.starts_at)
  return Number.isNaN(d) || d === 0 ? a.starts_at.localeCompare(b.starts_at) : d
}

/**
 * Reconcilierea unui fetch integral cu ce s-a întâmplat cât era în zbor.
 * `fetchSeqRef` ordonează fetch-urile între ele, NU și față de realtime: un
 * răspuns citit ÎNAINTEA unui eveniment (B `confirmed`) și livrat DUPĂ el
 * (B `no_show` deja în listă) ar fi readus B la `confirmed`, iar harta de
 * conflicte ar fi blocat din nou masa eliberată. Rândurile atinse după pornirea
 * fetch-ului (eveniment realtime, scriere locală, re-citire mai nouă) păstrează
 * starea CURENTĂ (sau lipsa ei — un DELETE nu se învie; un INSERT/UPDATE cu
 * re-citire în zbor se așază când sosește re-citirea); restul vin din răspuns.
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
    if (!startsWithinRange(r.starts_at, range.from, range.to)) continue
    out.push(r)
  }
  out.sort(byStartsAt)
  return out
}

/**
 * Lista rezervărilor unui interval, ținută la zi prin realtime și cu scrieri
 * OPTIMISTE. Trei surse scriu aceeași listă — citiri de la server, evenimente
 * realtime și acțiunile omului — iar răspunsurile sosesc în orice ordine.
 * Regulile (unirea loturilor #429 și #404), fiecare cu testul ei:
 *
 *  1. UN SINGUR punct de scriere, `commitReservations` (USR10): ține și
 *     `reservationsRef`, lista cea mai recentă CERUTĂ, pe care se iau deciziile
 *     (USR8), nu lista comisă de React.
 *  2. O citire nu scrie peste ceva mai nou decât ea. Fiecare citire (listă sau
 *     un rând) primește la pornire un număr din `clockRef`; `touchedRef` ține,
 *     pe rând, momentul ultimei atingeri (eveniment, scriere locală — pornită
 *     ȘI încheiată —, re-citire aplicată). Un rând atins după pornirea citirii
 *     nu se ia din ea (USR7/USR9/USR11/USR15), iar o re-citire mai veche decât
 *     lista de pe ecran se aruncă (USR16).
 *  3. Un refuz readuce DOAR rândul scrierii, la ultima valoare AUTORITARĂ din
 *     registru, și doar dacă scrierea e încă proprietara rândului (UW5–UW9,
 *     USR13). Valoarea de la server APLICATĂ pe rând îi ia proprietatea
 *     (UW8/UW15).
 *  4. Când nu se poate ști cine a scris ultimul (rollback peste alte scrieri,
 *     succese suprapuse, citire sosită cu o scriere în zbor), rândul se
 *     RE-CITEȘTE după ultima scriere — serverul e arbitrul (UW10/UW16/USR14).
 *     La fel când rândul nu are de unde reveni: nu e pe ecran (USR18), i s-a
 *     golit join-ul mesei (USR17) sau re-citirea lui a eșuat (USR20).
 *  5. Nimic nu trece dintr-un restaurant în altul: generația
 *     (`restaurantGenRef`), `restaurant_id` (UW12/UW13) și lista golită la
 *     comutare (USR19).
 */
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
  // Ceasul citirilor și atingerilor (regula 2 de mai sus). Monoton: nu se
  // resetează nici la schimbarea restaurantului.
  const clockRef = useRef(0)
  const touchedRef = useRef<Map<string, number>>(new Map())
  // Pornirea ultimului fetch integral APLICAT: o re-citire pornită înaintea lui
  // e mai veche decât lista de pe ecran.
  const lastFullRef = useRef(0)
  // Ultima re-citire pornită pe fiecare rând: doar ea se reia când sosește
  // depășită (altfel două re-citiri suprapuse s-ar reporni una pe alta).
  const lastRereadRef = useRef<Map<string, number>>(new Map())
  const markTouched = useCallback((id: string) => {
    clockRef.current += 1
    touchedRef.current.set(id, clockRef.current)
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
    clockRef.current += 1
    const startedAt = clockRef.current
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
      // Lista se golește: nicio scriere în zbor nu mai are ce restaura.
      optimisticRef.current.clear()
      setError(e.message)
      commitReservations([])
    } else {
      const rows = (data ?? []) as Reservation[]
      const touched = new Set<string>()
      for (const [id, at] of touchedRef.current) {
        if (at > startedAt) touched.add(id)
        else touchedRef.current.delete(id)
      }
      // Rândurile luate din răspuns poartă acum valoarea serverului: scrierea
      // lor în zbor pierde dreptul la rollback, iar cererea ei poate fi comisă
      // DUPĂ citirea noastră → rândul se re-citește când se încheie (USR14).
      // Un rând atins după pornirea fetch-ului rămâne cel de pe ecran, deci își
      // păstrează și linia de bază: refuzul lui trebuie să aibă la ce reveni
      // (USR13).
      for (const id of flightsRef.current.keys()) {
        if (touched.has(id)) continue
        optimisticRef.current.delete(id)
        deferRereadIfInFlight(flightsRef.current, id)
      }
      lastFullRef.current = startedAt
      const fetchedRange: DateRange = { from: range.from, to: range.to }
      commitReservations((prev) =>
        reconcileFetchedReservations(rows, prev, touched, fetchedRange, restaurantId),
      )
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
    touchedRef.current.clear()
    lastRereadRef.current.clear()
    // Nici rândurile lui (cu patch-uri optimiste pe care nimeni nu le mai
    // încheie) nu rămân pe ecran sub titlul noului restaurant până sosește
    // lista: la X→Y→X, o atingere le-ar fi păstrat peste răspuns (USR19).
    if (reservationsRef.current.length > 0) commitReservations([])
  }, [restaurantId, commitReservations])

  // Re-citirea AUTORITARĂ a unui singur rând (cu join pe masă) și upsert
  // sortat: handler-ul realtime (INSERT / UPDATE ne-mergeabil), după o așezare
  // reușită (numele mesei NOI vine doar din join) și după un rollback făcut
  // peste alte scrieri în zbor (`endOptimisticFlight`). Nu respinge NICIODATĂ:
  // o re-citire eșuată cade pe refetch-ul integral.
  // `overFlight` = evenimentul care a cerut-o contrazice scrierea în zbor (vezi
  // handler-ul UPDATE): rezultatul se aplică și peste ea.
  const rereadRow = useCallback(
    async (id: string, overFlight = false): Promise<void> => {
      const gen = restaurantGenRef.current
      // Re-citire eșuată → refetch-ul integral. El nu rescrie însă un rând pe
      // care o scriere în zbor îl atinge la încheiere, deci și rândul se
      // re-citește după ea.
      const fallBack = () => {
        deferRereadIfInFlight(flightsRef.current, id)
        void fetchRef.current()
      }
      for (;;) {
        clockRef.current += 1
        const startedAt = clockRef.current
        lastRereadRef.current.set(id, startedAt)
        let fresh: Reservation | null
        try {
          const { data, error: fe } = await supabase
            .from('reservations')
            .select('*, table:tables(id,name,seats,zone)')
            .eq('id', id)
            .maybeSingle()
          if (gen !== restaurantGenRef.current) return
          if (fe) {
            fallBack()
            return
          }
          fresh = data as Reservation | null
        } catch {
          if (gen === restaurantGenRef.current) fallBack()
          return
        }
        const touchedAt = touchedRef.current.get(id) ?? 0
        if (touchedAt > startedAt) {
          // Ceva mai nou a atins rândul cât citeam (alt eveniment, altă
          // scriere): rezultatul poate fi dinaintea lui și l-ar rescrie
          // (USR11). Cu o scriere în zbor re-citim după ea; altfel o luăm de la
          // capăt, dacă nu a pornit-o deja altcineva — rândul de pe ecran poate
          // să nu aibă join-ul mesei.
          if (deferRereadIfInFlight(flightsRef.current, id)) return
          if (lastRereadRef.current.get(id) !== startedAt) return
          continue
        }
        // Un fetch integral pornit DUPĂ noi și deja aplicat are starea mai nouă.
        if (lastFullRef.current > startedAt) return
        // O scriere e în zbor pe rând: rezultatul poate fi dinaintea ei. Nu-l
        // aplicăm; rândul se re-citește după ea. Cu `overFlight` îl aplicăm,
        // dar rândul tot se re-citește la final.
        if (deferRereadIfInFlight(flightsRef.current, id) && !overFlight) return
        const { from, to } = rangeRef.current
        // Re-citirea e și ea autoritară (o scriere pornită între eveniment
        // și sosirea ei și-a luat linia de bază din rândul vechi).
        optimisticRef.current.delete(id)
        touchedRef.current.set(id, startedAt)
        commitReservations((prev) => {
          const without = prev.filter((r) => r.id !== id)
          // Rând dispărut, al altui restaurant sau ieșit din fereastra curentă
          // → doar scoatere.
          // Fereastra se compară pe INSTANTE (`startsWithinRange`): PostgREST
          // dă `+00:00`, intervalul `.000Z` — ca șiruri, o rezervare fix la
          // începutul intervalului ieșea din listă (UW14/USR5).
          if (
            !fresh ||
            fresh.restaurant_id !== restaurantRef.current ||
            !startsWithinRange(fresh.starts_at, from, to)
          ) {
            return without
          }
          return [...without, fresh].sort(byStartsAt)
        })
        return
      }
    },
    [commitReservations],
  )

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
          // Rândul e „atins”: o citire pornită înaintea evenimentului nu are
          // voie să-l rescrie (regula 2).
          const touchedId =
            (payload.new as { id?: string } | null)?.id ??
            (payload.old as { id?: string } | null)?.id
          if (touchedId) markTouched(touchedId)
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
          let overFlight = false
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
              // Valoarea autoritară se aplică ACUM: invalidează proprietatea
              // chiar dacă e egală cu patch-ul optimist (UW8).
              optimisticRef.current.delete(id)
              commitReservations((prev) => prev.map((r) => (r.id === id ? { ...r, ...row } : r)))
              return
            }
            // Altcineva a mutat STATUSUL cât scrierea noastră e în zbor (ex.
            // `no_show` peste un „Așezat” neconfirmat): nu e o valoare de
            // dinaintea scrierii, deci re-citirea se aplică fără s-o aștepte
            // (USR8). Un eveniment cu statusul NESCHIMBAT față de linia de bază
            // (un reminder, UW15) așteaptă scrierea.
            const base = optimisticRef.current.get(id)?.base.status
            overFlight =
              base !== undefined &&
              row.status !== undefined &&
              row.status !== base &&
              row.status !== existing?.status
          }
          // INSERT sau UPDATE ne-mergeabil → un singur rând cu join.
          void rereadRow(id, overFlight)
        },
      )
      .subscribe()
    return () => {
      void supabase.removeChannel(ch)
    }
  }, [restaurantId, commitReservations, markTouched, rereadRow])

  // Scriere optimistă cu rollback pe rând. Doar scrierea care e ÎNCĂ
  // proprietara rândului (ultima pornită, fără valoare autoritară sosită între
  // timp) restaurează, iar restaurează linia de bază AUTORITARĂ din registru —
  // nu valoarea văzută la pornire, care putea fi patch-ul altei scrieri în zbor.
  // Eroarea ajunge mereu la apelant. Un rollback făcut cât alte scrieri pe rând
  // sunt încă în zbor lasă rezultatul lor fără loc de reconciliere: după ultima,
  // rândul se RE-CITEȘTE de la server (UW10), nu se ghicește. La fel orice
  // refuz pe un rând cu bază NESIGURĂ — re-citire realtime amânată (UW15) sau
  // succese suprapuse sosite în altă ordine decât commit-urile (UW16).
  // `shown` = câmpurile arătate optimist (pot fi mai multe decât cele trimise:
  // momentul așezării, numele mesei); `send` = scrierea propriu-zisă.
  const writeOptimistic = useCallback(
    async (
      id: string,
      shown: Partial<Reservation>,
      send: () => Promise<void>,
      opts: { rereadOnSuccess?: boolean; refetchOnRefusal?: boolean } = {},
    ): Promise<void> => {
      const token = ++writeTokenRef.current
      // Registrul și numărătoarea sunt golite la comutarea restaurantului; o
      // scriere pornită înainte de comutare NU are voie să atingă intrările
      // create după (X→Y→X: ar decrementa numărătoarea unei scrieri noi pe
      // același rând și re-citirea ei n-ar mai fi amânată, UW13).
      const gen = restaurantGenRef.current
      startOptimisticFlight(flightsRef.current, id)
      beginOptimisticWrite(
        optimisticRef.current,
        reservationsRef.current.find((r) => r.id === id),
        shown,
        token,
      )
      markTouched(id)
      commitReservations((p) => p.map((r) => (r.id === id ? { ...r, ...shown } : r)))
      // Rândul nu mai e în lista de pe ecran la încheiere (alt interval ales
      // între timp) sau n-a fost niciodată (acțiune din „Neconfirmate /
      // expirate”): `markTouched` îl scoate din răspunsul unui fetch în curs,
      // iar lista curentă n-are ce păstra — rezervarea ar LIPSI din listă.
      // Se re-citește după ultima scriere (USR18).
      const rereadIfOffScreen = () => {
        if (!reservationsRef.current.some((r) => r.id === id)) {
          deferRereadIfInFlight(flightsRef.current, id)
        }
      }
      try {
        await send()
      } catch (e) {
        if (gen !== restaurantGenRef.current) throw e
        const base = settleOptimisticWrite(optimisticRef.current, id, token, shown, false)
        markTouched(id)
        if (base) commitReservations((p) => revertOptimisticRow(p, id, base, shown))
        // Fetch-ul integral pornește ÎNAINTEA re-citirii rândului: re-citirea,
        // mai nouă, câștigă pe rândul ei.
        if (opts.refetchOnRefusal) void fetchRef.current()
        // Fără drept la rollback (un eveniment a luat rândul între timp),
        // `table` rămâne cum l-a golit patch-ul așezării: payload-ul realtime
        // nu poartă join-ul, iar refetch-ul nu rescrie un rând atins după el.
        // Rândul se re-citește, altfel arăta „fără masă” pe o masă alocată
        // (USR17).
        if (base === null && 'table' in shown) deferRereadIfInFlight(flightsRef.current, id)
        rereadIfOffScreen()
        if (endOptimisticFlight(flightsRef.current, id, base !== null)) void rereadRow(id)
        throw e
      }
      if (gen !== restaurantGenRef.current) return
      settleOptimisticWrite(optimisticRef.current, id, token, shown, true)
      // Încheierea atinge și ea rândul: o citire pornită cât scrierea era în
      // zbor poate fi dinaintea commit-ului.
      markTouched(id)
      // Un succes peste alte scrieri în zbor a mutat baza în ordinea
      // RĂSPUNSURILOR: un refuz ulterior re-citește rândul (UW16).
      noteOptimisticSuccess(flightsRef.current, id)
      if (opts.rereadOnSuccess) deferRereadIfInFlight(flightsRef.current, id)
      rereadIfOffScreen()
      if (endOptimisticFlight(flightsRef.current, id, false)) {
        const reread = rereadRow(id)
        if (opts.rereadOnSuccess) await reread
      }
    },
    [commitReservations, markTouched, rereadRow],
  )

  const updateStatus = useCallback(
    (id: string, status: ReservationStatus) =>
      writeOptimistic(id, { status }, () => updateReservationRow(id, { status })),
    [writeOptimistic],
  )

  const assignTable = useCallback(
    async (id: string, tableId: string | null) => {
      await updateReservationRow(id, { table_id: tableId })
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
      const current = reservationsRef.current.find((r) => r.id === id)
      await writeOptimistic(
        id,
        {
          status: 'seated',
          table_id: tableId,
          // Masă schimbată → numele joinat al mesei vechi nu mai e valabil;
          // până la re-citire rândul arată „fără masă”, nu numele greșit.
          table: current?.table_id === tableId ? current.table : null,
          // Momentul așezării pentru panoul „Stadiu mese”
          // (`boardReservationsByTable`, 30 min de grație): fără el panoul ar
          // citi ora ultimei editări (ex. 09:00) și ar arăta masa „Liberă”
          // până la realtime (recenzie CodeRabbit pe #419). Optimist ora
          // clientului (doar local), apoi cea a serverului, din re-citire.
          updated_at: new Date().toISOString(),
        },
        // Mig 343: RPC-ul `seat_reservation` (ospătarul poate alege masa);
        // eroarea păstrează `hint`-ul, pe care WaiterPage îl traduce.
        () => seatReservationOnTable(id, tableId),
        // Succes: numele mesei noi vine din join, nu din evenimentul realtime
        // (patch-ul optimist a schimbat deja `table_id`, deci merge-ul ar păstra
        // `table`-ul vechi). Refuz: serverul poate fi schimbat și altceva
        // (masa ocupată de altă rezervare) → refetch integral.
        { rereadOnSuccess: true, refetchOnRefusal: true },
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

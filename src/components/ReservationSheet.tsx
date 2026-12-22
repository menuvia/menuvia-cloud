// ReservationSheet — bottom sheet pentru rezervări publice (anon).
// Submit prin RPC create_reservation_public (SECURITY DEFINER, advisory lock).
// Layout inspirat de design ialoc.ro: chip-pills orizontale + trust strip.
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { FocusTrap } from './ui/FocusTrap'
import { useBodyScrollLock } from '../hooks/useBodyScrollLock'
import type { CSSProperties, ReactNode } from 'react'
import { supabase } from '../lib/supabase'
import { T, type PublicMenuStringKey } from '../lib/publicMenuStrings'
import { Tf, guestLocale } from '../lib/guestI18n'
import { guestErrorKey } from '../lib/guestErrors'
import type { Restaurant } from '../lib/qr'
import {
  fetchPublicFloorPlan,
  fetchTablesAvailability,
  type PublicFloorTable,
  type TableAvailabilityRow,
} from '../lib/qr'
import type { FloorLayout } from '../lib/floorPlan'
import { CANVAS_W, CANVAS_H } from '../lib/floorPlan'
import type { MenuTheme } from '../lib/themes'
import { legibleOn, readableTextOn } from '../lib/themes'
import FloorPlanViewer from './menu/FloorPlanViewer'
import { Icon } from './ui/Icon'
import {
  createReservationPublic,
  getReservationIdempotencyKey,
  rotateReservationIdempotencyKey,
  isTerminalReservation,
} from '../lib/reservations'
import PhoneInput from './PhoneInput'
import { DEFAULT_CALLING_CODE, toE164 } from '../lib/phone'
import {
  buildReservationSlots,
  reservationDayBounds,
  reservationSlotInstantIso,
} from '../lib/reservationSlots'
import { formatTimeInZone, formatYmd, isoToZonedYMD, restaurantTimeZone } from '../lib/dates'

interface PubColors {
  bg: string
  surface: string
  text: string
  text2: string
  text3: string
  border: string
  borderStrong: string
}

interface Props {
  restaurant: Restaurant
  theme: MenuTheme
  accent: string
  PUB: PubColors
  lang: string
  onClose: () => void
  /** Selectorul de limbă, deasupra formularului (lotul C8e): pe /rezervare/:slug
   *  foaia e deschisă din prima și acoperă pastilele din pagină, iar limba
   *  aleasă e și cea a confirmării (mig 328). Pe meniuri limba se alege acolo. */
  langSwitch?: ReactNode
}

interface PublicSettings {
  open_days: number[]
  open_time: string
  close_time: string
  slot_interval: number
  reservation_duration: number
  min_advance_hours: number
  max_advance_days: number
  max_party_size: number
}

interface CreateResult {
  reservation_id: string
  confirmation_code: string
  status: string
  table_name: string | null
  starts_at: string
  ends_at: string
  requested_zone: string | null
  party_size: number
}

// Logica sloturilor (zilele, instantul, filtrele) stă PURĂ în
// lib/reservationSlots.ts, pe fusul LOCALULUI (lotul G2c) — paritate cu
// validarea serverului din `create_reservation_public` (mig 298).
//
// Ce se AFIȘEAZĂ pe confirmare vine din RÂNDUL serverului, nu din starea
// formularului. Cât timp fiecare apel crea o rezervare nouă, cele două coincideau
// mereu; cu idempotență (mig 273) NU mai coincid — dacă răspunsul primei cereri
// s-a pierdut pe drum și clientul schimbă ora și retrimite, serverul întoarce
// corect rezervarea DEJA existentă, cu intervalul ei. Un ecran care ar arăta ora
// tastată acum ar minți despre o rezervare reală. Data și ora se formatează în
// fusul LOCALULUI (`isoToZonedYMD` + `formatYmd`, `formatTimeInZone`), cu fus
// invalid → București (înainte, un fus invalid arunca RangeError la randare).

export default function ReservationSheet({
  restaurant,
  theme,
  accent,
  PUB,
  lang,
  onClose,
  langSwitch,
}: Props) {
  useBodyScrollLock(true)
  // Fusul OPERAȚIONAL al localului (fus lipsă sau invalid → București, ca
  // `safe_time_zone` pe server) — sloturile, „azi/mâine/max" și confirmarea.
  const tz = restaurantTimeZone(restaurant)
  const [settings, setSettings] = useState<PublicSettings | null>(null)
  const [zones, setZones] = useState<string[]>([])
  const [partySize, setPartySize] = useState<number>(2)
  const [dateChoice, setDateChoice] = useState<'today' | 'tomorrow' | 'other'>('today')
  const [customDate, setCustomDate] = useState<string>('')
  const [zone, setZone] = useState<string | null>(null)
  const [timeSlot, setTimeSlot] = useState<string>('')
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  // PH-4: prefixul VIZIBIL, implicit +40. `<string>` explicit (capcana `as const`).
  const [phoneCc, setPhoneCc] = useState<string>(DEFAULT_CALLING_CODE)
  const [email, setEmail] = useState('')
  const [notes, setNotes] = useState('')
  const [submitting, setSubmitting] = useState(false)
  // Eroarea se ține ca CHEIE, nu ca text: selectorul de limbă (C8e) schimbă
  // `lang` cu alerta încă afișată, iar un text tradus la momentul erorii ar
  // rămâne în limba veche (la fel un refuz al serverului sosit după schimbare).
  const [error, setError] = useState<PublicMenuStringKey | null>(null)
  const [result, setResult] = useState<CreateResult | null>(null)
  // Cheia de idempotență a formularului (mig 273). Citită la montare din
  // sessionStorage, ca o retrimitere după refresh/Back să poarte ACEEAȘI cheie
  // și serverul să întoarcă rezervarea deja creată în loc să facă a doua.
  const idemKeyRef = useRef<string>(getReservationIdempotencyKey(restaurant.id))

  // ── Harta sălii (rezervare cu alegere pe hartă) — pur aditiv ────
  // Dacă restaurantul n-are floor_layout sau RPC-ul dă eroare, harta pur și
  // simplu nu se afișează, iar fluxul clasic (zonă text + auto-alocare) rămâne.
  const [floorLayout, setFloorLayout] = useState<FloorLayout | null>(null)
  const [publicTables, setPublicTables] = useState<PublicFloorTable[]>([])
  const [availability, setAvailability] = useState<TableAvailabilityRow[]>([])
  const [selectedTableId, setSelectedTableId] = useState<string | null>(null)
  // Bump pentru a re-declanșa efectul (guarded) de încărcare a disponibilității,
  // fără un fetch paralel separat care ar putea suprascrie cu date vechi.
  const [reloadNonce, setReloadNonce] = useState(0)
  const [mapLoading, setMapLoading] = useState(false)
  // Semnalizează că fetch-ul hărții/disponibilității a eșuat (rețea/RLS/timeout).
  // Neblocant: fluxul cu alocare automată rămâne complet utilizabil.
  const [mapError, setMapError] = useState(false)
  // Mesaj efemer la atingerea unei mese ocupate (feedback, se stinge singur).
  // Eticheta mesei ocupate (nu textul tradus) — se randează în limba CURENTĂ.
  const [occupiedTable, setOccupiedTable] = useState<string | null>(null)
  // Etichetele vizibile („NUMĂRUL DE PERSOANE"…) numesc rândurile de chip-uri.
  const partyLabelId = useId()
  const dateLabelId = useId()
  const zoneLabelId = useId()
  const timeLabelId = useId()
  const tableLabelId = useId()

  // Load public settings + zones via lightweight selects.
  // reservation_settings RLS = admin-only, dar avem nevoie de slot_interval,
  // open_time, close_time pe public — folosim RPC fără sau read direct?
  // Soluție: facem un select cu anon care primește un rând per restaurant
  // prin policy publică separată (TBD). Pentru acum: defaults + RPC va
  // valida server-side oricum.
  useEffect(() => {
    let cancelled = false
    async function load() {
      // OPT-R2: settings + zone-uri sunt interogări INDEPENDENTE — în paralel.
      // Try select public via dedicated read policy (settings public-readable).
      // Fallback la defaults dacă RLS blochează.
      const [{ data: s }, { data: tz }] = await Promise.all([
        supabase
          .from('reservation_settings')
          .select(
            'open_days, open_time, close_time, slot_interval, reservation_duration, min_advance_hours, max_advance_days, max_party_size',
          )
          .eq('restaurant_id', restaurant.id)
          .maybeSingle(),
        supabase
          .from('tables')
          .select('zone')
          .eq('restaurant_id', restaurant.id)
          .eq('is_active', true)
          .not('zone', 'is', null),
      ])
      if (cancelled) return
      const resolved: PublicSettings = (s as PublicSettings) ?? {
        open_days: [1, 2, 3, 4, 5, 6, 7],
        open_time: '10:00',
        close_time: '23:00',
        slot_interval: 30,
        reservation_duration: 90,
        min_advance_hours: 2,
        max_advance_days: 30,
        max_party_size: 20,
      }
      setSettings(resolved)
      // Clamp party-ul la limita reală: dacă restaurantul acceptă max 1 masă de
      // 1 loc, valoarea inițială hardcodată (2) ar fi respinsă tardiv de RPC.
      setPartySize((p) => Math.min(Math.max(p, 1), Math.max(resolved.max_party_size, 1)))

      const uniq = Array.from(
        new Set(
          ((tz ?? []) as { zone: string | null }[]).map((r) => r.zone).filter(Boolean) as string[],
        ),
      )
      setZones(uniq)
    }
    void load()
    return () => {
      cancelled = true
    }
    // DOAR pe restaurant, NU pe limbă (lotul C8e): pe /rezervare/:slug limba se
    // schimbă cu foaia deschisă, iar un refetch dădea `settings` o identitate
    // nouă → `slot` nou → efectul de disponibilitate deselecta masa aleasă pe
    // hartă și rezervarea pleca pe alocare automată. Ordinea zonelor (singurul
    // lucru dependent de limbă) se derivă mai jos, în `sortedZones`.
  }, [restaurant.id])

  // Zonele în ordinea alfabetică a limbii oaspetelui — derivate, fără refetch.
  const sortedZones = useMemo(
    () => [...zones].sort((a, b) => a.localeCompare(b, guestLocale(lang))),
    [zones, lang],
  )

  // „Azi", „Mâine" și ultima zi rezervabilă, pe ziua LOCALULUI (nu a
  // telefonului): un oaspete din alt fus vedea „azi" ziua lui. Se calculează la
  // randare — o foaie lăsată deschisă peste miezul nopții se actualizează la
  // următoarea interacțiune.
  const bounds = reservationDayBounds(Date.now(), settings?.max_advance_days ?? 30, tz)

  const chosenDateYmd = useMemo(() => {
    if (dateChoice === 'today') return bounds.today
    if (dateChoice === 'tomorrow') return bounds.tomorrow
    return customDate
  }, [dateChoice, customDate, bounds.today, bounds.tomorrow])

  // Trecerea miezului nopții (foaie lăsată deschisă) mută „Azi"/„Mâine" pe alte
  // zile, iar aceeași etichetă de oră ar însemna ALT instant — pe un slot de după
  // miezul nopții, efectul de mai jos o păstrează fiindcă eticheta există și în
  // lista nouă. Ora aleasă se golește, ca oaspetele s-o aleagă din nou
  // (recenzia CodeRabbit pe #380, RS-S).
  const lastTodayRef = useRef(bounds.today)
  useEffect(() => {
    if (lastTodayRef.current === bounds.today) return
    lastTodayRef.current = bounds.today
    setTimeSlot('')
  }, [bounds.today])

  const slots = useMemo(() => {
    if (!settings || !chosenDateYmd) return []
    return buildReservationSlots(chosenDateYmd, settings, Date.now(), tz)
  }, [settings, chosenDateYmd, tz])

  // Auto-reset time if no longer valid
  useEffect(() => {
    if (timeSlot && !slots.includes(timeSlot)) setTimeSlot('')
  }, [slots, timeSlot])

  // Slotul complet (starts_at ISO + ends_at derivat din durata din settings).
  // ends_at = starts_at + reservation_duration (minute) — aceeași durată pe care
  // RPC-ul o folosește implicit când p_duration_minutes e null. Fără party/dată/
  // oră complete → null (harta nu se încarcă).
  const slot = useMemo(() => {
    if (!settings || !chosenDateYmd || !timeSlot) return null
    // Data reală a slotului (ziua următoare pentru sloturile de după miezul nopții).
    const startsAt = reservationSlotInstantIso(chosenDateYmd, timeSlot, settings, tz)
    if (startsAt == null) return null
    const endsAt = new Date(
      new Date(startsAt).getTime() + settings.reservation_duration * 60_000,
    ).toISOString()
    return { startsAt, endsAt }
  }, [settings, chosenDateYmd, timeSlot, tz])

  // Reîncarcă disponibilitatea (folosit la eroarea table_unavailable). Trece prin
  // efectul guarded de mai jos (nonce) ca un răspuns întârziat pentru slotul
  // vechi să nu suprascrie disponibilitatea proaspătă.
  const reloadAvailability = useCallback(() => {
    setReloadNonce((n) => n + 1)
  }, [])

  // La schimbarea slotului (dată/oră/party): încarcă în paralel harta + disponibilitatea.
  // Deselectăm masa aleasă — nu mai e garantată pentru noul slot.
  useEffect(() => {
    if (!slot || !restaurant.slug) {
      setFloorLayout(null)
      setPublicTables([])
      setAvailability([])
      setSelectedTableId(null)
      return
    }
    let cancelled = false
    const slug = restaurant.slug
    setMapLoading(true)
    setMapError(false)
    setOccupiedTable(null)
    setSelectedTableId(null)
    void Promise.all([
      fetchPublicFloorPlan(slug),
      fetchTablesAvailability(slug, slot.startsAt, slot.endsAt, partySize),
    ])
      .then(([plan, avail]) => {
        if (cancelled) return
        setFloorLayout(plan.floor_layout)
        setPublicTables(plan.tables)
        setAvailability(avail)
        setMapLoading(false)
      })
      .catch(() => {
        // Orice respingere (rețea/RLS/timeout): oprim spinner-ul ca harta să nu
        // rămână blocată și arătăm un mesaj neblocant. Fără hartă, fluxul cade
        // înapoi pe alocarea automată (p_table_id = null).
        if (cancelled) return
        setFloorLayout(null)
        setPublicTables([])
        setAvailability([])
        setMapError(true)
        setMapLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [slot, restaurant.slug, partySize, reloadNonce])

  // Feedback-ul de masă ocupată se stinge singur după câteva secunde.
  useEffect(() => {
    if (!occupiedTable) return
    const id = window.setTimeout(() => setOccupiedTable(null), 3500)
    return () => window.clearTimeout(id)
  }, [occupiedTable])

  // Harta se afișează doar dacă există un layout cu cel puțin o masă pe primul etaj.
  const hasFloorMap = useMemo(
    () => floorLayout != null && (floorLayout.floors[0]?.tables.length ?? 0) > 0,
    [floorLayout],
  )

  const availabilityByTableId = useMemo(() => {
    const m = new Map<string, boolean>()
    for (const r of availability) m.set(r.table_id, r.is_available)
    return m
  }, [availability])

  const tablesByName = useMemo(() => {
    const m = new Map<string, string>()
    for (const t of publicTables) m.set(t.name.trim().toLowerCase(), t.id)
    return m
  }, [publicTables])

  // Masa aleasă pe hartă (pentru chip-ul de confirmare afișat în afara SVG-ului).
  const selectedTable = useMemo(
    () => publicTables.find((t) => t.id === selectedTableId) ?? null,
    [publicTables, selectedTableId],
  )

  const submit = useCallback(async () => {
    setError(null)
    if (!chosenDateYmd) {
      setError('rs_choose_date')
      return
    }
    if (!timeSlot) {
      setError('rs_choose_time')
      return
    }
    if (!settings) return
    if (name.trim().length === 0) {
      setError('rs_name_required')
      return
    }
    if (phone.trim().length === 0) {
      setError('rs_phone_required')
      return
    }
    // PH-4: E.164 cu prefixul VIZIBIL ales. Forma națională a unui număr străin
    // (SE/CH/FR „07…”) ar fi fost citită de server drept +407… — SMS la un străin.
    const phoneE164 = toE164(phoneCc, phone)
    if (!phoneE164) {
      setError('phone_invalid')
      return
    }
    // Email opțional, dar dacă e completat trebuie să fie valid (altfel se stoca orice string).
    if (email.trim().length > 0 && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim())) {
      setError('rs_email_invalid')
      return
    }
    // `slug` e opțional pe tipul Restaurant; fără el nu există RPC de rezervare.
    const slug = restaurant.slug
    if (!slug) {
      setError('rs_unavailable_here')
      return
    }
    // Data reală a slotului (mâine pentru sloturile de după miezul nopții).
    const startsAt = reservationSlotInstantIso(chosenDateYmd, timeSlot, settings, tz)
    if (startsAt == null) {
      setError('rs_choose_time')
      return
    }
    setSubmitting(true)
    // Cheia de idempotență (mig 273): dublu-tap, revenire cu Back sau retrimitere
    // după un răspuns pierdut pe rețea trebuie să întoarcă ACEEAȘI rezervare, nu
    // să creeze a doua. Se rotește DOAR pe succes, mai jos.
    let row: Awaited<ReturnType<typeof createReservationPublic>>
    try {
      row = await createReservationPublic(
        {
          p_slug: slug,
          p_customer_name: name.trim(),
          p_customer_phone: phoneE164,
          p_party_size: partySize,
          p_starts_at: startsAt,
          p_customer_email: email.trim().length > 0 ? email.trim() : null,
          p_special_requests: notes.trim().length > 0 ? notes.trim() : null,
          p_duration_minutes: null,
          p_zone: zone,
          // Masa aleasă pe hartă (null = auto-alocare, comportamentul clasic).
          p_table_id: selectedTableId,
        },
        idemKeyRef.current,
        // Limba în care oaspetele a văzut formularul (mig 328): confirmarea și
        // reminderul (SMS + email) pleacă în ea, nu în limba de bază a localului.
        lang,
      )
    } catch (err) {
      setSubmitting(false)
      // Mapăm erorile DB cunoscute la mesaje prietenoase (nu expunem text brut Postgres).
      // Se citește ÎNTÂI `hint`-ul, care e contractul STABIL al RPC-ului
      // (`using hint = 'table_unavailable'`), și abia apoi textul mesajului:
      // mesajele sunt în română, se pot reformula sau traduce, iar o potrivire
      // care depinde doar de ele se rupe tăcut și cade pe mesajul generic.
      // `createReservationPublic` păstrează `hint`/`code` pe Error tocmai pentru asta.
      // Contextul rezervării: plafonul anti-abuz și modulul oprit au textul lor.
      const opts = {
        fallback: 'err_reservation_failed',
        overrides: {
          err_rate_limit_order: 'err_rate_limit_reservation',
          err_module_disabled: 'err_reservations_off',
        },
      } as const
      // Masa aleasă tocmai a fost luată de altcineva (hint `table_unavailable`).
      // Reîncărcăm disponibilitatea și deselectăm, ca clientul să aleagă alta.
      if (guestErrorKey(err, opts) === 'err_table_unavailable') {
        setSelectedTableId(null)
        void reloadAvailability()
      }
      setError(guestErrorKey(err, opts))
      return
    }
    setSubmitting(false)
    // Rotim DOAR după ce serverul a confirmat: o rotire mai devreme ar face ca o
    // retrimitere să pară o cerere nouă (dublura revine), iar una mai târziu ar
    // face ca următoarea rezervare legitimă de pe același telefon să fie
    // deduplicată tăcut de server.
    idemKeyRef.current = rotateReservationIdempotencyKey(restaurant.id)
    // O retrimitere idempotentă poate întoarce o rezervare ANULATĂ între timp:
    // cheia rămâne legată de rândul ei, iar ecranul de succes are doar două stări
    // („confirmată" / „în așteptare"), deci ar prezenta un rând mort drept
    // rezervare primită. Cheia tocmai s-a rotit, deci o retrimitere chiar creează
    // una nouă — fără rotire, clientul ar rămâne blocat pe rândul mort.
    if (isTerminalReservation(row.status)) {
      setError('rs_previous_cancelled')
      return
    }
    setResult(row)
  }, [settings, chosenDateYmd, timeSlot, name, phone, phoneCc, partySize, email, notes, zone, selectedTableId, reloadAvailability, restaurant.slug, restaurant.id, tz, lang])

  const maxParty = settings?.max_party_size ?? 20
  // Accentul vine din Setări (7 culori) sau din temă: textul PESTE el și accentul
  // folosit ca TEXT (cod, linkuri) trec AA prin calcul, nu prin alb fix.
  const onAccent = readableTextOn(accent, PUB.text)
  const accentInk = legibleOn(accent, PUB.bg)
  const accentInkOnSurface = legibleOn(accent, PUB.surface)

  const chipBase: CSSProperties = {
    padding: '10px 14px',
    borderRadius: 10,
    fontSize: 14,
    fontWeight: 500,
    border: `1.5px solid ${PUB.border}`,
    background: PUB.surface,
    color: PUB.text,
    cursor: 'pointer',
    flexShrink: 0,
    whiteSpace: 'nowrap',
    fontFamily: theme.fonts.body,
  }
  const chipActive = (active: boolean): CSSProperties =>
    active ? { background: accent, color: onAccent, borderColor: accent, fontWeight: 700 } : {}
  // Selecția nu se vede DOAR prin culoare (WCAG 1.4.1): bifă vizibilă pe chip-ul
  // ales + `aria-pressed` pe buton pentru cititoarele de ecran.
  const chipMark = (active: boolean) =>
    active ? (
      <span aria-hidden="true" style={{ marginRight: 4 }}>
        ✓
      </span>
    ) : null
  // Roșul erorii, lizibil pe suprafața casetei în orice temă (era #E05555 pe un
  // fundal roz: ~3:1, iar pe tema dark și mai puțin).
  const errorInk = legibleOn(theme.colors.error, PUB.surface)

  const labelStyle: CSSProperties = {
    fontSize: 11,
    letterSpacing: '0.1em',
    fontWeight: 600,
    color: PUB.text2,
    marginTop: 22,
    marginBottom: 10,
  }
  // 16px: sub 16px Safari pe iOS mărește pagina la fiecare focus pe câmp.
  const inputStyle: CSSProperties = {
    width: '100%',
    padding: '12px 14px',
    border: `1.5px solid ${PUB.border}`,
    borderRadius: 10,
    fontSize: 16,
    fontFamily: theme.fonts.body,
    background: PUB.surface,
    color: PUB.text,
    outline: 'none',
    boxSizing: 'border-box',
  }

  // ── SUCCESS state ─────────────────────────────────────────────
  if (result) {
    const isConfirmed = result.status === 'confirmed'
    // Pending fără masă alocată ≠ pending care așteaptă confirmare admin.
    // Mesaj diferit ca să nu sugerăm clientului că rezervarea poate fi refuzată.
    const isPendingNoTable = !isConfirmed && !result.table_name
    return (
      <SheetShell
        onClose={onClose}
        PUB={PUB}
        theme={theme}
        accent={accent}
        title={restaurant.name}
        lang={lang}
      >
        <div style={{ padding: '32px 22px', textAlign: 'center' }}>
          <div
            style={{
              width: 64,
              height: 64,
              borderRadius: '50%',
              background: isConfirmed ? accent : PUB.surface,
              border: isConfirmed ? 'none' : `2px solid ${accent}`,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              margin: '0 auto 16px',
              color: isConfirmed ? onAccent : accentInkOnSurface,
            }}
          >
            <Icon name={isConfirmed ? 'check' : 'clock'} size={32} strokeWidth={2} />
          </div>
          <div
            style={{
              fontFamily: theme.fonts.heading,
              fontSize: 24,
              fontWeight: 600,
              color: PUB.text,
              marginBottom: 8,
            }}
          >
            {T(lang, isConfirmed ? 'reserve_success_title' : 'reserve_pending_title')}
          </div>
          {!isConfirmed && (
            <div style={{ fontSize: 14, color: PUB.text2, marginBottom: 16, lineHeight: 1.5 }}>
              {T(lang, isPendingNoTable ? 'reserve_pending_no_table_sub' : 'reserve_pending_sub')}
            </div>
          )}
          <div
            style={{
              background: PUB.surface,
              border: `1px solid ${PUB.border}`,
              borderRadius: 14,
              padding: 18,
              margin: '20px 0',
              textAlign: 'left',
            }}
          >
            <div
              style={{ fontSize: 11, color: PUB.text2, letterSpacing: '0.08em', marginBottom: 4 }}
            >
              {T(lang, 'reserve_code_label')}
            </div>
            <div
              style={{
                fontFamily: theme.fonts.heading,
                fontSize: 22,
                color: accentInkOnSurface,
                letterSpacing: '0.18em',
                fontWeight: 600,
                marginBottom: 14,
              }}
            >
              {result.confirmation_code}
            </div>
            <div style={{ fontSize: 14, color: PUB.text, marginBottom: 4 }}>
              {formatYmd(isoToZonedYMD(result.starts_at, tz) ?? '', guestLocale(lang), {
                weekday: 'long',
                day: 'numeric',
                month: 'long',
              })}{' '}
              · {formatTimeInZone(result.starts_at, tz)}
            </div>
            <div style={{ fontSize: 13, color: PUB.text2 }}>
              {result.party_size}{' '}
              {result.party_size === 1 ? T(lang, 'rs_person_one') : T(lang, 'rs_person_many')}
              {result.table_name ? ' · ' + result.table_name : ''}
            </div>
          </div>
          {email.trim().length > 0 && (
            <div style={{ fontSize: 12, color: PUB.text3, marginBottom: 14 }}>
              {T(lang, 'reserve_email_reminder')}
            </div>
          )}
          {restaurant.phone && (
            <div style={{ fontSize: 13, color: PUB.text2, marginBottom: 10 }}>
              {T(lang, 'reserve_call_if_change')}:{' '}
              <a
                href={'tel:' + restaurant.phone}
                style={{ color: accentInk, textDecoration: 'none' }}
              >
                {restaurant.phone}
              </a>
            </div>
          )}
          {/* Anulare online pe cod (mig 256/257) — linkul poartă codul, ca
              clientul să anuleze în 2 tap-uri (anti no-show din audit), și
              limba în care a rezervat (lotul C8e): pagina de anulare citește
              `?lang=`, deci nu cade pe limba browserului. */}
          {restaurant.slug && (
            <div style={{ fontSize: 12, color: PUB.text3, marginBottom: 22 }}>
              {T(lang, 'rs_cannot_make_it')}{' '}
              <a
                href={`/rezervare/${restaurant.slug}?cancel=${encodeURIComponent(result.confirmation_code)}&lang=${encodeURIComponent(lang)}`}
                style={{ color: accentInk, textDecoration: 'underline' }}
              >
                {T(lang, 'rs_cancel_online')}
              </a>
            </div>
          )}
          <div style={{ display: 'flex', gap: 10, flexDirection: 'column' }}>
            <button
              onClick={() => {
                setResult(null)
                setError(null)
                setName('')
                setPhone('')
                setEmail('')
                setNotes('')
              }}
              style={{
                padding: '14px 20px',
                background: accent,
                border: 'none',
                borderRadius: 12,
                color: onAccent,
                fontFamily: theme.fonts.body,
                fontSize: 14,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {T(lang, 'reserve_add_another')}
            </button>
            <button
              onClick={onClose}
              style={{
                padding: '14px 20px',
                background: 'transparent',
                border: `1.5px solid ${PUB.border}`,
                borderRadius: 12,
                color: PUB.text,
                fontFamily: theme.fonts.body,
                fontSize: 14,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {T(lang, 'reserve_back_to_menu')}
            </button>
          </div>
        </div>
      </SheetShell>
    )
  }

  // ── FORM state ────────────────────────────────────────────────
  return (
    <SheetShell
      onClose={onClose}
      PUB={PUB}
      theme={theme}
      accent={accent}
      title={restaurant.name}
      lang={lang}
    >
      <div
        style={{
          padding: '10px 18px 12px',
          background: PUB.surface,
          color: PUB.text2,
          fontSize: 13,
          borderBottom: `1px solid ${PUB.border}`,
        }}
      >
        {T(lang, 'reserve_trust')}
      </div>
      <div style={{ padding: '6px 22px 22px', flex: 1, overflowY: 'auto' }}>
        {langSwitch != null && <div style={{ padding: '12px 0 2px' }}>{langSwitch}</div>}
        {/* Party size */}
        <div id={partyLabelId} style={labelStyle}>
          {T(lang, 'reserve_party_label')}
        </div>
        <div
          role="group"
          aria-labelledby={partyLabelId}
          style={{
            display: 'flex',
            gap: 8,
            overflowX: 'auto',
            scrollbarWidth: 'none',
            paddingBottom: 4,
          }}
          data-testid="party-size-row"
        >
          {Array.from({ length: Math.min(maxParty, 20) }, (_, i) => i + 1).map((n) => (
            <button
              key={n}
              type="button"
              aria-pressed={partySize === n}
              onClick={() => setPartySize(n)}
              style={{
                ...chipBase,
                minWidth: 48,
                height: 48,
                padding: 0,
                fontSize: 16,
                fontWeight: 600,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                ...chipActive(partySize === n),
              }}
            >
              {chipMark(partySize === n)}
              {n}
            </button>
          ))}
        </div>

        {/* Date */}
        <div id={dateLabelId} style={labelStyle}>
          {T(lang, 'reserve_date_label')}
        </div>
        <div
          role="group"
          aria-labelledby={dateLabelId}
          style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 8 }}
        >
          <button
            type="button"
            aria-pressed={dateChoice === 'today'}
            onClick={() => setDateChoice('today')}
            style={{
              ...chipBase,
              padding: '14px 8px',
              textAlign: 'center',
              ...chipActive(dateChoice === 'today'),
            }}
          >
            {chipMark(dateChoice === 'today')}
            {T(lang, 'reserve_today')}
          </button>
          <button
            type="button"
            aria-pressed={dateChoice === 'tomorrow'}
            onClick={() => setDateChoice('tomorrow')}
            style={{
              ...chipBase,
              padding: '14px 8px',
              textAlign: 'center',
              ...chipActive(dateChoice === 'tomorrow'),
            }}
          >
            {chipMark(dateChoice === 'tomorrow')}
            {T(lang, 'reserve_tomorrow')}
          </button>
          <button
            type="button"
            aria-pressed={dateChoice === 'other'}
            onClick={() => setDateChoice('other')}
            style={{
              ...chipBase,
              padding: '14px 8px',
              textAlign: 'center',
              ...chipActive(dateChoice === 'other'),
            }}
          >
            {chipMark(dateChoice === 'other')}
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                verticalAlign: 'bottom',
              }}
            >
              <Icon name="calendar" size={16} />
              {T(lang, 'reserve_other_date')}
            </span>
          </button>
        </div>
        {dateChoice === 'other' && (
          <input
            type="date"
            value={customDate}
            min={bounds.pickerMin}
            // Nu lăsăm clientul să aleagă o dată dincolo de fereastra permisă
            // (RPC-ul o respinge oricum). Fallback 30 zile dacă settings n-a venit.
            max={bounds.max}
            onChange={(e) => setCustomDate(e.target.value)}
            style={{ ...inputStyle, marginTop: 10 }}
          />
        )}

        {/* Zone (only if any zones defined) */}
        {sortedZones.length > 0 && (
          <>
            <div id={zoneLabelId} style={labelStyle}>
              {T(lang, 'reserve_zone_label')}
            </div>
            <div
              role="group"
              aria-labelledby={zoneLabelId}
              style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}
            >
              <button
                type="button"
                aria-pressed={zone === null}
                onClick={() => setZone(null)}
                style={{ ...chipBase, ...chipActive(zone === null) }}
              >
                {chipMark(zone === null)}
                {T(lang, 'reserve_zone_any')}
              </button>
              {sortedZones.map((z) => (
                <button
                  key={z}
                  type="button"
                  aria-pressed={zone === z}
                  onClick={() => setZone(z)}
                  style={{ ...chipBase, ...chipActive(zone === z) }}
                >
                  {chipMark(zone === z)}
                  {z}
                </button>
              ))}
            </div>
          </>
        )}

        {/* Time */}
        <div id={timeLabelId} style={labelStyle}>
          {T(lang, 'reserve_time_label')}
        </div>
        {slots.length === 0 ? (
          <div style={{ fontSize: 13, color: PUB.text2, padding: '10px 0' }}>
            {T(lang, 'reserve_no_slots')}
          </div>
        ) : (
          <div
            role="group"
            aria-labelledby={timeLabelId}
            style={{
              display: 'flex',
              gap: 8,
              overflowX: 'auto',
              scrollbarWidth: 'none',
              paddingBottom: 4,
            }}
            data-testid="time-slot-row"
          >
            {slots.map((s) => (
              <button
                key={s}
                type="button"
                aria-pressed={timeSlot === s}
                onClick={() => setTimeSlot(s)}
                style={{
                  ...chipBase,
                  fontVariantNumeric: 'tabular-nums',
                  ...chipActive(timeSlot === s),
                }}
              >
                {chipMark(timeSlot === s)}
                {s}
              </button>
            ))}
          </div>
        )}

        {/* Placeholder cât timp se încarcă harta — evită saltul vizual când
            secțiunea „Alege masa" ar apărea brusc după fetch. */}
        {slot && mapLoading && !hasFloorMap && (
          <>
            <div style={labelStyle}>{T(lang, 'reserve_pick_table_label')}</div>
            <div
              aria-busy="true"
              aria-live="polite"
              style={{
                width: '100%',
                aspectRatio: `${CANVAS_W} / ${CANVAS_H}`,
                borderRadius: 12,
                border: `1px solid ${PUB.border}`,
                background: PUB.surface,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: PUB.text3,
                fontSize: 13,
              }}
            >
              {T(lang, 'reserve_map_loading')}
            </div>
          </>
        )}

        {/* Mesaj neblocant dacă harta n-a putut fi încărcată — fluxul cu
            alocare automată rămâne complet funcțional. */}
        {slot && mapError && !mapLoading && (
          <div
            role="status"
            style={{
              marginTop: 12,
              padding: '10px 14px',
              borderRadius: 10,
              background: PUB.surface,
              border: `1px solid ${PUB.border}`,
              color: PUB.text2,
              fontSize: 13,
            }}
          >
            {T(lang, 'reserve_map_error')}
          </div>
        )}

        {/* Alege masa pe hartă (opțional) — pur aditiv, apare doar dacă
            restaurantul are o hartă a sălii cu mese și e ales un slot. */}
        {hasFloorMap && floorLayout && (
          <>
            <div id={tableLabelId} style={labelStyle}>
              {T(lang, 'reserve_pick_table_label')}
            </div>
            <div
              role="group"
              aria-labelledby={tableLabelId}
              style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 10 }}
            >
              <button
                type="button"
                aria-pressed={selectedTableId === null}
                onClick={() => setSelectedTableId(null)}
                style={{ ...chipBase, ...chipActive(selectedTableId === null) }}
              >
                {chipMark(selectedTableId === null)}
                {T(lang, 'reserve_any_free_table')}
              </button>
              {/* Confirmarea mesei alese, în afara SVG-ului, cu buton de deselectare. */}
              {selectedTable && (
                <span
                  style={{
                    ...chipBase,
                    ...chipActive(true),
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 8,
                    cursor: 'default',
                  }}
                >
                  {Tf(lang, 'floor_table', { name: selectedTable.name })}
                  {selectedTable.seats != null
                    ? ` · ${selectedTable.seats} ${T(lang, 'reserve_seats_word')}`
                    : ''}
                  <button
                    type="button"
                    aria-label={T(lang, 'reserve_deselect_table')}
                    onClick={() => setSelectedTableId(null)}
                    style={{
                      width: 20,
                      height: 20,
                      borderRadius: '50%',
                      // Moștenește culoarea chip-ului (textul lizibil peste accent),
                      // conturată — nu alb fix peste accent.
                      border: '1.5px solid currentColor',
                      background: 'transparent',
                      color: 'inherit',
                      cursor: 'pointer',
                      fontSize: 14,
                      lineHeight: 1,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      padding: 0,
                      flexShrink: 0,
                    }}
                  >
                    ×
                  </button>
                </span>
              )}
            </div>
            <div style={{ opacity: mapLoading ? 0.6 : 1, transition: 'opacity .15s' }}>
              <FloorPlanViewer
                layout={floorLayout}
                availabilityByTableId={availabilityByTableId}
                tablesByName={tablesByName}
                selectedTableId={selectedTableId}
                onSelectTable={(id) => setSelectedTableId(id)}
                onOccupiedTap={(tblLabel) => setOccupiedTable(tblLabel)}
                accent={accent}
                PUB={PUB}
                lang={lang}
              />
            </div>
            {/* Feedback efemer la atingerea unei mese ocupate. */}
            {occupiedTable && (
              <div
                role="status"
                style={{
                  fontSize: 12,
                  color: PUB.text2,
                  marginTop: 8,
                  padding: '8px 12px',
                  borderRadius: 8,
                  background: PUB.surface,
                  border: `1px solid ${PUB.border}`,
                }}
              >
                {Tf(lang, 'rs_table_taken', { name: occupiedTable })}
              </div>
            )}
            <div style={{ fontSize: 12, color: PUB.text3, marginTop: 8 }}>
              {T(lang, 'reserve_pick_table_hint')}
            </div>
          </>
        )}

        {/* Contact */}
        <div style={labelStyle}>{T(lang, 'reserve_contact_label')}</div>
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={T(lang, 'reserve_name')}
          aria-label={T(lang, 'reserve_name')}
          autoComplete="name"
          style={{ ...inputStyle, marginBottom: 10 }}
        />
        <div style={{ marginBottom: 10 }}>
          <PhoneInput
            cc={phoneCc}
            national={phone}
            onCcChange={setPhoneCc}
            onNationalChange={setPhone}
            lang={lang}
            placeholder={T(lang, 'reserve_phone')}
            inputStyle={inputStyle}
            hintColor={PUB.text3}
          />
        </div>
        <input
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder={T(lang, 'reserve_email_opt')}
          aria-label={T(lang, 'reserve_email_opt')}
          type="email"
          inputMode="email"
          autoComplete="email"
          style={{ ...inputStyle, marginBottom: 10 }}
        />
        <textarea
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          placeholder={T(lang, 'reserve_notes_opt')}
          rows={2}
          style={{ ...inputStyle, resize: 'vertical', minHeight: 60 }}
        />

        {error && (
          <div
            role="alert"
            style={{
              marginTop: 12,
              padding: '10px 14px',
              borderRadius: 10,
              background: PUB.surface,
              border: `1.5px solid ${errorInk}`,
              color: errorInk,
              fontSize: 13,
              fontWeight: 600,
            }}
          >
            {T(lang, error)}
          </div>
        )}
      </div>

      <div
        style={{
          padding: '14px 22px calc(14px + env(safe-area-inset-bottom, 0px))',
          borderTop: `1px solid ${PUB.border}`,
          background: PUB.bg,
        }}
      >
        {/* Informare Art. 13 GDPR la punctul de colectare (audit aug 2026):
            nume+telefon(+email) se cer obligatoriu, dar clientul final nu avea
            NICIO informare. Acum în toate cele 7 limbi (guestStrings), nu doar
            RO/EN cum era inline. */}
        <p style={{ fontSize: 11, color: PUB.text2, margin: '0 0 10px', lineHeight: 1.5 }}>
          {T(lang, 'rs_gdpr_note')}{' '}
          <a
            href="/confidentialitate"
            target="_blank"
            rel="noopener noreferrer"
            style={{ color: accentInk, textDecoration: 'underline' }}
          >
            {T(lang, 'rs_privacy_policy')}
          </a>
        </p>
        <button
          onClick={submit}
          disabled={submitting}
          style={{
            width: '100%',
            padding: '16px',
            background: accent,
            color: onAccent,
            border: 'none',
            borderRadius: 12,
            fontFamily: theme.fonts.body,
            fontSize: 15,
            fontWeight: 700,
            cursor: submitting ? 'wait' : 'pointer',
            opacity: submitting ? 0.7 : 1,
            boxShadow: `0 4px 14px ${accent}55`,
          }}
        >
          {submitting ? T(lang, 'reserve_submitting') : T(lang, 'reserve_submit')}
        </button>
      </div>
    </SheetShell>
  )
}

interface ShellProps {
  onClose: () => void
  PUB: PubColors
  theme: MenuTheme
  accent: string
  title: string
  lang: string
  children: React.ReactNode
}

function SheetShell({ onClose, PUB, theme, accent, title, lang, children }: ShellProps) {
  // Bara de titlu e plină de accent: textul și butonul de închidere folosesc
  // culoarea lizibilă peste accent (butonul o are ca FUNDAL, cu „×" în accent —
  // același contrast, inversat), nu alb fix.
  const onAccent = readableTextOn(accent, PUB.text)
  // Semantică de dialog modal (paritate cu ProductSheet): focus în panou la
  // deschidere, restaurare la închidere + Escape → onClose. Ref-ul pe onClose
  // ține varianta curentă fără să re-monteze efectul la fiecare re-randare.
  const panelRef = useRef<HTMLDivElement | null>(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null
    panelRef.current?.focus()
    function onKeyDown(e: KeyboardEvent): void {
      if (e.key === 'Escape') onCloseRef.current()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      prev?.focus()
    }
  }, [])
  return (
    <div
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(26,18,8,0.55)',
        display: 'flex',
        alignItems: 'flex-end',
        justifyContent: 'center',
        zIndex: 160,
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        style={{
          background: PUB.bg,
          borderRadius: '20px 20px 0 0',
          width: '100%',
          maxWidth: 480,
          maxHeight: '92vh',
          display: 'flex',
          flexDirection: 'column',
          outline: 'none',
        }}
      >
        <FocusTrap />
        {/* Accent header bar */}
        <div
          style={{
            background: accent,
            color: onAccent,
            padding: '14px 18px',
            display: 'flex',
            alignItems: 'center',
            gap: 12,
            borderRadius: '20px 20px 0 0',
          }}
        >
          <button
            onClick={onClose}
            aria-label={T(lang, 'close')}
            style={{
              width: 32,
              height: 32,
              borderRadius: '50%',
              background: onAccent,
              color: accent,
              border: 'none',
              fontSize: 18,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontWeight: 700,
            }}
          >
            ×
          </button>
          <div
            style={{
              flex: 1,
              fontFamily: theme.fonts.heading,
              fontSize: 18,
              fontWeight: 600,
              letterSpacing: '-0.01em',
            }}
          >
            {title}
          </div>
        </div>
        {children}
      </div>
    </div>
  )
}

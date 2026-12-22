// PickupCheckoutSheet — extras din PublicMenuPage pentru code-splitting.
// Lazy-loaded: apare doar când utilizatorul deschide checkout-ul de pickup.
import { useState, useMemo, useRef, useEffect, useId } from 'react'
import { FocusTrap } from './ui/FocusTrap'
import { Icon } from './ui/Icon'
import { useBodyScrollLock } from '../hooks/useBodyScrollLock'
import {
  createOrder,
  getOrderPublicStatus,
  getPickupIdempotencyKey,
  rotatePickupIdempotencyKey,
  serverOrderTotal,
} from '../lib/orders'
import type { OrderConfirmationPayload, PublicOrderStatus } from '../lib/orders'
import {
  beginPickupAttempt,
  clearPickupPending,
  isFinalServerRefusal,
  isPickupPendingStale,
  markPickupAttemptAnswered,
  markPickupAttemptEnded,
  newPickupPendingRecord,
  pickupFingerprint,
  pickupItemsFingerprint,
  pickupQuietSince,
  pickupRecordForSend,
  readPickupPending,
  refusalIsFinal,
  writePickupPending,
} from '../lib/pickupPending'
import type { PickupPendingPayload, PickupPendingRecord, PickupResolved } from '../lib/pickupPending'
import { buildPickupSlots } from '../lib/pickupSlots'
import { formatTimeInZone, safeTimeZone } from '../lib/dates'
import type { CartItem } from '../lib/orders'
import { fmtPrice, type MenuCurrency } from '../lib/currency'
import type { Restaurant } from '../lib/qr'
import type { MenuTheme } from '../lib/themes'
import { legibleOn, readableTextOn } from '../lib/themes'
import PhoneInput from './PhoneInput'
import { DEFAULT_CALLING_CODE, toE164 } from '../lib/phone'
import { T, type PublicMenuStringKey } from '../lib/publicMenuStrings'
import { Tf } from '../lib/guestI18n'
import { guestErrorKey, isPickupRefusal, isStaleMenuGuestError, PICKUP_ERROR_OPTS } from '../lib/guestErrors'

interface PUBColors {
  bg: string
  surface: string
  text: string
  text2: string
  text3: string
  border: string
  borderStrong: string
}

export interface PickupCheckoutProps {
  restaurant: Restaurant
  cart: CartItem[]
  cartTotal: number
  theme: MenuTheme
  accent: string
  PUB: PUBColors
  onClose: () => void
  onSuccess: (short_id: string, pickup_time: string | null, total: number) => void
  /** Refuzul spune că meniul din telefon e vechi (produs epuizat/scos,
   *  opțiuni sau extra-uri care nu mai sunt valabile): pagina reface meniul,
   *  ca linia din coș să fie marcată (lotul O4a). */
  onStaleMenu?: () => void
  /** Coșul are linii care nu mai corespund meniului: trimiterea e blocată. */
  blocked?: boolean
  /** Numele liniilor din coș a căror categorie NU se servește la ora de
   *  ridicare `at` (programul categoriei, lotul C4b / mig 335). Serverul judecă
   *  ridicarea la ora ALEASĂ, deci foaia oferă doar sloturile fără blocaje. */
  closedCartLinesAt?: (at: Date) => readonly string[]
  // Moneda meniului (mig 205) — default RON, ca la call-site-urile istorice.
  currency?: MenuCurrency
  // Limba aleasă de oaspete — toate textele sheet-ului. NU decide prefixul
  // implicit al telefonului (PH-4, lib/phone.ts).
  lang?: string
}

// Cât așteaptă confirmarea „Comanda a fost plasată” după totalul de server.
// Comanda E creată deja: peste prag cădem pe totalul întors de create_order,
// nu ținem oaspetele pe „Se trimite”.
const SERVER_TOTAL_WAIT_MS = 4000

// Plafonul lui create_order (recenzia #414). supabase-js n-are timeout pe
// `rpc`, iar prima trimitere ține foaia închisă (5d489f4e) — fără plafon, o
// conexiune agățată (Wi-Fi captiv, tunel QUIC mort) ține oaspetele pe „Se
// trimite” fără ieșire. 20 s: create_order e sub o secundă pe rețea bună, iar
// pe server nu poate depăși `statement_timeout` (anon 3 s pe prod). La
// depășire rezultatul e NECUNOSCUT (nu „nu s-a trimis”): foaia trece în
// starea neconfirmată, cu instantaneul păstrat (lib/pickupPending).
const CREATE_ORDER_CEILING_MS = 20_000

// Stările foii (recenzia #414, retry-to-resolve):
//   idle          formularul;
//   sending       prima trimitere (sau confirmarea finală): închiderea BLOCATĂ;
//   unconfirmed   rezultat necunoscut: închiderea PERMISĂ, formularul înlocuit
//                 de instantaneul trimis; singura acțiune = „Încearcă din nou”,
//                 care retrimite INSTANTANEUL cu cheia LUI, nu coșul viu;
//   resolving     retrimiterea instantaneului în zbor: închiderea BLOCATĂ, cu
//                 același plafon ca prima trimitere (recenzia #414, runda 5 —
//                 închisă de oaspete, o comandă găsită ajungea doar în store și
//                 oaspetele n-o mai vedea); mesajul spune că se confirmă, nu
//                 „încearcă din nou”;
//   previousFound instantaneul s-a dovedit plasat, iar coșul de acum diferă:
//                 oaspetele alege explicit (golește coșul / îl păstrează pentru
//                 o comandă NOUĂ, cu cheie nouă).
type Phase = 'idle' | 'sending' | 'unconfirmed' | 'resolving' | 'previousFound'

type Outcome =
  | { kind: 'placed'; order: PickupResolved }
  | { kind: 'cancelled'; order: PickupResolved }
  | { kind: 'refused'; err: unknown; final: boolean }
  | { kind: 'unknown'; err: unknown }
  | { kind: 'timeout' }

interface AttemptCtx {
  record: PickupPendingRecord
  /** Coșul viu diferă de instantaneu (retrimiterea REZOLVĂ comanda veche). */
  itemsChanged: boolean
  /** Rezultatul vine din STORE (`resolved`), nu dintr-un răspuns de acum:
   *  starea se re-verifică la server înaintea confirmării. */
  stored?: boolean
}

/**
 * Totalul de plătit la ridicare, confirmat de server (lotul C8b). Happy Hour
 * se aplică la COMMIT (trigger amânat, mig 077), deci create_order întoarce
 * suma DINAINTEA reducerii (contract mig 191, HH1). O comandă pickup n-are
 * sesiune de masă, deci get_order_public_status întoarce payload-ul COMPLET
 * (mig 092) — cu totalul ȘI starea de ACUM (o comandă din store poate fi
 * anulată între timp). UN singur apel; orice eșec sau depășire → `null`.
 * Nu aruncă.
 */
async function fetchOrderStatus(orderId: string): Promise<PublicOrderStatus | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), SERVER_TOTAL_WAIT_MS)
    })
    const status = await Promise.race([getOrderPublicStatus(orderId, null), timeout])
    // Alt id decât cel cerut = formă necunoscută, nu o stare a comenzii noastre.
    if (status == null || (status.id != null && status.id !== orderId)) return null
    return status
  } catch {
    return null
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

function toResolved(o: OrderConfirmationPayload): PickupResolved {
  return { id: o.id, short_id: o.short_id, status: o.status, total: o.total }
}

/**
 * Rezultatul unei trimiteri ajunge în store ORICUM — montată sau nu foaia:
 * comanda găsită se păstrează (`resolved`) ca redeschiderea s-o arate cu #id,
 * iar un refuz FINAL șterge instantaneul (cheia rămâne, nefolosită). Doar
 * dacă instantaneul din store e încă AL ACESTEI chei.
 */
function applyOutcomeToStore(scope: string, key: string, o: Outcome): void {
  const cur = readPickupPending(scope)
  if (!cur || cur.key !== key) return
  if (o.kind === 'placed' || o.kind === 'cancelled') {
    writePickupPending(scope, { ...cur, resolved: o.order })
  } else if (o.kind === 'refused' && o.final && !cur.resolved) {
    clearPickupPending(scope)
  }
}

interface InitialPending {
  record: PickupPendingRecord | null
  phase: Phase
  /** Instantaneul trebuie aruncat la montare — DOAR pe un rezultat final
   *  cunoscut (comanda veche anulată) — cu rotația cheii, în efect, nu în
   *  inițializator (StrictMode). */
  drop: boolean
  cancelledShortId: string | null
}

// Vechimea NU aruncă instantaneul și NU rotește cheia (recenzia #414, runda
// 3): un instantaneu nerezolvat, oricât de vechi, se rezolvă prin server
// (cheia găsește comanda, inclusiv anulată de janitorul 288, sau e refuzată);
// unul rezolvat arată comanda găsită. Rotația oarbă de la 6 h lăsa coșul
// salvat retrimisibil sub o cheie nouă → comandă DUBLĂ.
function initialPending(scope: string): InitialPending {
  const record = readPickupPending(scope)
  if (!record) return { record: null, phase: 'idle', drop: false, cancelledShortId: null }
  if (record.resolved?.status === 'cancelled') {
    return { record: null, phase: 'idle', drop: true, cancelledShortId: record.resolved.short_id }
  }
  return { record, phase: record.resolved ? 'previousFound' : 'unconfirmed', drop: false, cancelledShortId: null }
}

export default function PickupCheckoutSheet({
  restaurant,
  cart,
  cartTotal,
  theme,
  accent,
  PUB,
  onClose,
  onSuccess,
  onStaleMenu,
  blocked = false,
  closedCartLinesAt,
  currency = 'RON',
  lang = 'ro',
}: PickupCheckoutProps) {
  useBodyScrollLock(true)
  // Cheie de idempotență PERSISTATĂ (sessionStorage per restaurant, prefixul
  // `menuvia_idem_pickup:` NESCHIMBAT): retry-urile după un răspuns pierdut
  // refolosesc aceeași cheie chiar dacă foaia a fost închisă/redeschisă sau
  // pagina reîncărcată (audit v3 FC-01).
  const idemScope = String(restaurant.slug ?? restaurant.id ?? 'pickup')
  const [init] = useState<InitialPending>(() => initialPending(idemScope))
  const idempotencyKeyRef = useRef<string>(getPickupIdempotencyKey(idemScope))
  const [phase, setPhase] = useState<Phase>(init.phase)
  // Instantaneul în așteptare (oglinda din store pentru randare).
  const [pendingRec, setPendingRec] = useState<PickupPendingRecord | null>(init.record)
  // Comanda veche găsită (previousFound).
  const [previous, setPrevious] = useState<PickupResolved | null>(init.record?.resolved ?? null)
  const [unknownKey, setUnknownKey] = useState<PublicMenuStringKey>('pk_unconfirmed')
  const [resolvingChanged, setResolvingChanged] = useState(false)
  // Precompletat din instantaneu (telefonul E.164 — `+` îl face internațional).
  const [name, setName] = useState(init.record?.payload.customer_name ?? '')
  const [phone, setPhone] = useState(init.record?.payload.customer_phone ?? '')
  // PH-4: prefixul VIZIBIL, implicit +40. `<string>` explicit (capcana `as const`).
  const [phoneCc, setPhoneCc] = useState<string>(DEFAULT_CALLING_CODE)
  const [pickupTime, setPickupTime] = useState<string>('')
  const [error, setError] = useState<string | null>(
    init.cancelledShortId ? Tf(lang, 'pk_prev_cancelled', { id: init.cancelledShortId }) : null,
  )
  // Refuz definitiv (ux-guest-10): localul nu primește comenzi cu ridicare —
  // Planul 1 sau downgrade. Din mig 309 pagina publică nu mai arată ridicarea
  // fără `pickup_orders`, deci refuzul ajunge aici doar când planul a coborât
  // între încărcarea paginii și trimitere, sau pe o bază fără 309. Foaia nu mai
  // oferă „Trimite", doar întoarcerea la meniu.
  const [refused, setRefused] = useState(false)
  const submitting = phase === 'sending' || phase === 'resolving'
  // Etichetele vizibile numesc câmpurile (înainte erau doar text deasupra lor).
  const nameId = useId()
  const phoneId = useId()
  const slotsLabelId = useId()
  const panelMsgId = useId()
  const onAccent = readableTextOn(accent, PUB.text)
  // Roșul erorii, lizibil pe suprafața casetei în orice temă.
  const errorInk = legibleOn(theme.colors.error, PUB.surface)

  // De la PRIMA trimitere până la rezultat foaia NU se poate închide (5d489f4e):
  // închisă atunci, comanda ar putea exista pe server fără nicio confirmare.
  // Plafonul eliberează închiderea (starea neconfirmată nu mai e o capcană:
  // instantaneul din store e sursa retrimiterilor, nu coșul).
  const finalizingRef = useRef(false)
  const mountedRef = useRef(true)
  // Foaia demontată de PĂRINTE cât închiderea era blocată (PKW3/PKW7, ex.
  // refreshMenu care stinge ridicarea) — prima trimitere SAU o retrimitere —:
  // un succes venit ORICÂND după SE PROPAGĂ. Demontată de OASPETE (închidere
  // permisă: după plafon / starea neconfirmată) → răspunsul doar se scrie în store.
  const unmountedWhileFinalizingRef = useRef(false)
  const ceilingTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  // Doar ultima trimitere are voie să schimbe foaia.
  const attemptSeqRef = useRef(0)
  const clearCeiling = (): void => {
    if (ceilingTimerRef.current !== undefined) {
      clearTimeout(ceilingTimerRef.current)
      ceilingTimerRef.current = undefined
    }
  }
  useEffect(() => {
    mountedRef.current = true
    return () => {
      // Demontată de PĂRINTE cât trimiterea ținea închiderea blocată: un
      // răspuns venit ORICÂND după (fără termen — recenzia #414, runda 3) se
      // propagă prin onSuccess. Un termen lăsa comanda plasată tăcut, cu coșul
      // retrimisibil, iar cu ridicarea stinsă foaia nici nu se mai redeschidea.
      mountedRef.current = false
      unmountedWhileFinalizingRef.current = finalizingRef.current
      // Plafonul NU supraviețuiește foii (recenzia #414): fără asta, timerul
      // rula după demontare și ținea închiderea foii vii degeaba.
      if (ceilingTimerRef.current !== undefined) {
        clearTimeout(ceilingTimerRef.current)
        ceilingTimerRef.current = undefined
      }
    }
  }, [])
  // Comandă veche ANULATĂ (rezultat final cunoscut): aruncat + cheie nouă.
  useEffect(() => {
    if (!init.drop) return
    clearPickupPending(idemScope)
    idempotencyKeyRef.current = rotatePickupIdempotencyKey(idemScope)
  }, [init.drop, idemScope])

  // Instantaneu deja REZOLVAT la montare (recenzia #414, runda 4): starea
  // salvată e de atunci, nu de acum. O citire (read-only — NU create_order:
  // o comandă ștearsă de personal ar fi re-creată din instantaneu) arată
  // anularea în locul „comanda #X a fost plasată”. Eșecul citirii nu schimbă
  // nimic: butoanele re-verifică oricum (commitPlaced, `stored`).
  const verifiedOnMountRef = useRef(false)
  useEffect(() => {
    const rec = init.record
    const order = rec?.resolved
    if (verifiedOnMountRef.current || !rec || !order) return
    verifiedOnMountRef.current = true
    void fetchOrderStatus(order.id).then((status) => {
      if (status?.status !== 'cancelled') return
      if (readPickupPending(idemScope)?.key !== rec.key) return
      if (finalizingRef.current) return // confirmarea în curs își face singură verificarea
      dropCancelledSnapshot(order.short_id, rec)
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- o singură dată, pe instantaneul de la montare
  }, [])

  // Semantică de dialog modal (paritate cu QrCartSheet/ProductSheet): Escape
  // închide, focusul intră în panou la deschidere și se restaurează la închidere.
  const panelRef = useRef<HTMLDivElement>(null)
  // Caseta instantaneului: focusul intră în ea la fiecare schimbare de stare a
  // ei (butonul apăsat dispare sau devine inactiv — altfel focusul cădea pe
  // body, iar cititorul de ecran nu anunța schimbarea).
  const pendingBoxRef = useRef<HTMLDivElement>(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const requestClose = (): void => {
    if (finalizingRef.current) return
    onCloseRef.current()
  }
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null
    panelRef.current?.focus()
    function onKeyDown(e: KeyboardEvent): void {
      if (e.key === 'Escape' && !finalizingRef.current) onCloseRef.current()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      prev?.focus()
    }
  }, [])

  // Helper pur (lib/pickupSlots) — suportă și programul peste miezul nopții
  // (ex. food truck 18:00–02:00), cu aceeași doctrină ca rezervările (mig 201).
  // Fusul LOCALULUI (proiecția publică îl expune, mig 219/281), nu al
  // telefonului — sloturile și eticheta lor se citesc în același fus.
  const tz = safeTimeZone(restaurant.timezone)
  const slots = useMemo(
    () => buildPickupSlots(restaurant.pickup_settings, new Date(), tz),
    [restaurant.pickup_settings, tz],
  )

  // Lotul C4b: doar orele la care se servește TOT coșul (programul categoriilor).
  // Niciuna → numim liniile care au alt program, în loc de un refuz `category_unavailable`
  // după ce oaspetele și-a completat numele și telefonul.
  const { openSlots, scheduleConflicts } = useMemo(() => {
    const blockers = slots.map((iso) => closedCartLinesAt?.(new Date(iso)) ?? [])
    const open = slots.filter((_, i) => blockers[i].length === 0)
    return {
      openSlots: open,
      scheduleConflicts: open.length === 0 ? [...new Set(blockers.flat())] : [],
    }
  }, [slots, closedCartLinesAt])
  const noCommonSlot = slots.length > 0 && openSlots.length === 0

  const submitBlocked = submitting || blocked || noCommonSlot || (slots.length > 0 && !pickupTime)
  const cartItemsFp = useMemo(() => pickupItemsFingerprint(cart), [cart])

  /** Comanda e a oaspetelui și coșul e ea: instantaneul se șterge, cheia se
   *  rotește și onSuccess vine — sincron, fără await între ele (recenzia
   *  #414: o reîncărcare în timpul citirii totalului găsește instantaneul cu
   *  `resolved`, deci redeschiderea arată comanda, nu o retrimite). Ora din
   *  confirmare e cea TRIMISĂ (instantaneul), nu câmpul de acum. */
  async function commitPlaced(
    order: PickupResolved,
    rec: PickupPendingRecord,
    readTotal: boolean,
    stored = false,
  ): Promise<void> {
    finalizingRef.current = true
    if (mountedRef.current) setPhase('sending')
    const status = readTotal && mountedRef.current ? await fetchOrderStatus(order.id) : null
    if (stored) {
      // Rezultat din STORE (recenzia #414, runda 4): starea salvată poate fi
      // de acum 12 h+ — janitorul 288 sau personalul a putut anula comanda
      // între timp. Confirmarea statică (onSuccess golește coșul) se dă doar
      // pe starea de ACUM: anulată → ca un rezultat final „anulată”.
      if (status?.status === 'cancelled') {
        dropCancelledSnapshot(order.short_id, rec)
        return
      }
      if (status == null && isPickupPendingStale(rec)) {
        // Starea de acum necunoscută pe un instantaneu VECHI: nicio
        // confirmare oarbă. Foaia rămâne pe comanda găsită (se poate închide
        // sau reîncerca); nimic nu se rotește, nimic nu se șterge.
        finalizingRef.current = false
        if (mountedRef.current) {
          setPhase('previousFound')
          setError(T(lang, 'err_network'))
        }
        return
      }
    }
    const total = serverOrderTotal(status) ?? Number(order.total)
    if (readPickupPending(idemScope)?.key === rec.key) clearPickupPending(idemScope)
    idempotencyKeyRef.current = rotatePickupIdempotencyKey(idemScope)
    finalizingRef.current = false
    if (mountedRef.current) {
      setPendingRec(null)
      setPrevious(null)
    }
    onSuccess(order.short_id, rec.payload.pickup_time, total)
  }

  /** Comanda din instantaneu s-a dovedit ANULATĂ acum (rezultat final
   *  cunoscut): instantaneul se aruncă și cheia se rotește — doar dacă store-ul
   *  ține încă ACEST instantaneu (alt drum l-a putut rezolva între timp). */
  function dropCancelledSnapshot(shortId: string, rec: PickupPendingRecord): void {
    if (readPickupPending(idemScope)?.key === rec.key) {
      clearPickupPending(idemScope)
      idempotencyKeyRef.current = rotatePickupIdempotencyKey(idemScope)
    }
    finalizingRef.current = false
    if (!mountedRef.current) return
    setPendingRec(null)
    setPrevious(null)
    setPhase('idle')
    setError(Tf(lang, 'pk_prev_cancelled', { id: shortId }))
  }

  /** Textul refuzului în limba oaspetelui + reîmprospătarea meniului când
   *  refuzul spune că meniul din telefon e vechi (lotul O4a) — pe AMBELE
   *  ramuri (finală și ne-finală). */
  function refusalKey(err: unknown): PublicMenuStringKey {
    // Hint-urile din create_order (mig 191) + gate-ul de plan (mig 290) +
    // mesajele brute → text în limba oaspetelui (lib/guestErrors).
    const key = guestErrorKey(err, PICKUP_ERROR_OPTS)
    if (isStaleMenuGuestError(err)) onStaleMenu?.()
    return key
  }

  function showUnknown(ctx: AttemptCtx): void {
    finalizingRef.current = false
    if (!mountedRef.current) return
    setError(null)
    setPendingRec(readPickupPending(idemScope) ?? ctx.record)
    setUnknownKey(ctx.itemsChanged ? 'pk_prev_still_unknown' : 'pk_unconfirmed')
    setPhase('unconfirmed')
  }

  async function handleOutcome(o: Outcome, ctx: AttemptCtx): Promise<void> {
    switch (o.kind) {
      case 'timeout':
      case 'unknown':
        showUnknown(ctx)
        return
      case 'refused': {
        if (!o.final) {
          // O cerere anterioară pe aceeași cheie poate încă comite: refuzul de
          // acum nu dovedește nimic despre ea — instantaneul RĂMÂNE. Motivul
          // serverului se spune totuși (altfel caseta repeta „poate a ajuns,
          // încearcă din nou” fără nicio explicație), iar meniul vechi se
          // reîmprospătează.
          showUnknown(ctx)
          if (!mountedRef.current) return
          setError(T(lang, refusalKey(o.err)))
          return
        }
        finalizingRef.current = false
        if (!mountedRef.current) return
        setPendingRec(null)
        setPrevious(null)
        setPhase('idle')
        const key = refusalKey(o.err)
        setRefused(isPickupRefusal(key))
        // Coș schimbat: refuzul privea comanda VECHE, nu coșul de acum.
        setError(ctx.itemsChanged && !isPickupRefusal(key) ? T(lang, 'pk_prev_not_placed') : T(lang, key))
        return
      }
      case 'cancelled':
        // Cheia e consumată de o comandă anulată: cheie nouă, coșul rămâne.
        if (readPickupPending(idemScope)?.key === ctx.record.key) clearPickupPending(idemScope)
        idempotencyKeyRef.current = rotatePickupIdempotencyKey(idemScope)
        finalizingRef.current = false
        if (!mountedRef.current) return
        setPendingRec(null)
        setPrevious(null)
        setPhase('idle')
        setError(Tf(lang, 'pk_prev_cancelled', { id: o.order.short_id }))
        return
      case 'placed':
        if (ctx.itemsChanged) {
          // Coșul diferă de comanda găsită: NIMIC automat — nici onSuccess
          // (ar goli coșul editat), nici o comandă nouă (dublură).
          finalizingRef.current = false
          if (!mountedRef.current) return
          setPendingRec(readPickupPending(idemScope) ?? ctx.record)
          setPrevious(o.order)
          setPhase('previousFound')
          return
        }
        await commitPlaced(o.order, ctx.record, true, ctx.stored === true)
    }
  }

  /** O trimitere a INSTANTANEULUI `rec`, cu cheia LUI. Instantaneul se scrie
   *  în store ÎNAINTEA cererii (o reîncărcare în zbor lasă un marcaj onest). */
  function runAttempt(rec: PickupPendingRecord, itemsChanged: boolean): void {
    const scope = idemScope
    const now = Date.now()
    const sent = pickupRecordForSend(rec, now)
    writePickupPending(scope, sent)
    setPendingRec(sent)
    const finish = beginPickupAttempt(scope, now)
    const attempt = ++attemptSeqRef.current
    const ctx: AttemptCtx = { record: sent, itemsChanged }
    let created: Promise<OrderConfirmationPayload>
    try {
      created = createOrder({
        restaurant_id: restaurant.id,
        source: 'pickup',
        table_id: null,
        qr_token_id: null,
        notes: null,
        cart: sent.payload.cart,
        idempotency_key: sent.key,
        pickup_time: sent.payload.pickup_time,
        customer_name: sent.payload.customer_name,
        customer_phone: sent.payload.customer_phone,
      })
    } catch (err) {
      created = Promise.reject(err)
    }
    const settled: Promise<Outcome> = created.then(
      (order): Outcome => {
        finish()
        markPickupAttemptAnswered(scope, sent.key, now)
        const o = toResolved(order)
        return o.status === 'cancelled' ? { kind: 'cancelled', order: o } : { kind: 'placed', order: o }
      },
      (err: unknown): Outcome => {
        finish()
        console.error('[PickupCheckout] error:', err)
        if (isFinalServerRefusal(err)) {
          // Liniștea se măsoară de la ultima ALTĂ trimitere rămasă FĂRĂ
          // răspuns de server și de la ultima cerere moartă fără răspuns —
          // recitite acum (una concurentă poate să fi primit răspuns sau să fi
          // murit cât aceasta era în zbor). O trimitere anterioară care a
          // primit un refuz NU mai prelungește grația (recenzia #414, runda 5).
          const cur = readPickupPending(scope)
          const quietSince = pickupQuietSince(cur && cur.key === sent.key ? cur : sent, now)
          markPickupAttemptAnswered(scope, sent.key, now)
          return { kind: 'refused', err, final: refusalIsFinal(scope, quietSince) }
        }
        markPickupAttemptEnded(scope, sent.key)
        return { kind: 'unknown', err }
      },
    )
    // Înaintea ascultătorului: când foaia reacționează, store-ul e la zi.
    void settled.then((o) => applyOutcomeToStore(scope, sent.key, o))
    void listen(settled, attempt, ctx)
  }

  async function listen(settled: Promise<Outcome>, attempt: number, ctx: AttemptCtx): Promise<void> {
    const ceiling = new Promise<Outcome>((resolve) => {
      clearCeiling()
      ceilingTimerRef.current = setTimeout(() => resolve({ kind: 'timeout' }), CREATE_ORDER_CEILING_MS)
    })
    const first = await Promise.race([settled, ceiling])
    if (attempt === attemptSeqRef.current) clearCeiling()
    if (!mountedRef.current) {
      // PKW3/PKW3b/PKW7: demontată de PĂRINTE cât închiderea era blocată
      // (prima trimitere sau o retrimitere), iar
      // serverul a acceptat → confirmarea se propagă, ORICÂND ar veni
      // răspunsul (oaspetele n-a închis nimic; fără onSuccess comanda rămânea
      // tăcută, cu coșul retrimisibil). Demontată de OASPETE (închidere
      // permisă) → doar store-ul, redeschiderea o arată cu #id.
      if (first.kind === 'placed' && !ctx.itemsChanged && unmountedWhileFinalizingRef.current) {
        await commitPlaced(first.order, ctx.record, false)
      }
      return
    }
    if (attempt !== attemptSeqRef.current) return
    await handleOutcome(first, ctx)
    if (first.kind !== 'timeout') return
    // Răspunsul întârziat al cererii abandonate: cât foaia e montată și încă
    // pe ACEASTĂ trimitere, e un rezultat normal (coșul nu se poate edita cu
    // foaia deschisă). După demontare — doar store-ul (niciodată onSuccess).
    const late = await settled
    if (!mountedRef.current || attempt !== attemptSeqRef.current) return
    if (late.kind === 'unknown') return
    await handleOutcome(late, ctx)
  }

  /** „Încearcă din nou” din starea neconfirmată: retrimite INSTANTANEUL. */
  function retryPending(): void {
    const rec = readPickupPending(idemScope)
    if (!rec) {
      // Un refuz final întârziat l-a șters între timp: înapoi la formular.
      setPendingRec(null)
      setPhase('idle')
      return
    }
    const itemsChanged = cartItemsFp !== rec.itemsFingerprint
    const ctx: AttemptCtx = { record: rec, itemsChanged, stored: true }
    if (rec.resolved) {
      void handleOutcome(
        rec.resolved.status === 'cancelled'
          ? { kind: 'cancelled', order: rec.resolved }
          : { kind: 'placed', order: rec.resolved },
        ctx,
      )
      return
    }
    setError(null)
    setResolvingChanged(itemsChanged)
    // Coș NESCHIMBAT — ca prima trimitere: închiderea e blocată până la
    // rezultat sau plafon, altfel oaspetele care închide acum n-ar mai vedea
    // comanda găsită (PKW7). Coș SCHIMBAT — fără capcană (PKW8): comanda
    // găsită nu confirmă niciodată automat coșul editat, deci blocarea n-ar
    // apăra nimic; rezultatul rămâne în store și se arată la redeschidere.
    finalizingRef.current = !itemsChanged
    setPhase('resolving')
    runAttempt(rec, itemsChanged)
  }

  /** previousFound, coș schimbat: oaspetele păstrează coșul pentru o comandă
   *  NOUĂ. Cheia veche e a comenzii găsite → cheie nouă; trimiterea rămâne un
   *  gest explicit („Trimite”), nu se face automat. */
  function keepCartForNewOrder(): void {
    clearPickupPending(idemScope)
    idempotencyKeyRef.current = rotatePickupIdempotencyKey(idemScope)
    setPendingRec(null)
    setPrevious(null)
    setError(null)
    setPhase('idle')
  }

  function submitOrder(): void {
    if (blocked) return
    if (slots.length === 0) {
      setError(T(lang, 'pk_closed_now'))
      return
    }
    if (noCommonSlot) return
    if (name.trim().length === 0) {
      setError(T(lang, 'err_name_required'))
      return
    }
    // Telefonul e OBLIGATORIU pentru pickup: create_order respinge comenzile
    // pickup fără telefon valid (is_valid_phone, mig 046/191). PH-4: îl trimitem
    // în E.164, cu prefixul VIZIBIL ales — forma națională a unui număr străin
    // ar fi primit „comanda e gata” pe telefonul unui străin din România (mig 228).
    const phoneE164 = toE164(phoneCc, phone)
    if (!phoneE164) {
      setError(T(lang, 'phone_invalid'))
      return
    }
    if (!pickupTime || !openSlots.includes(pickupTime)) {
      setError(T(lang, 'err_pickup_time_missing'))
      return
    }
    const payload: PickupPendingPayload = {
      cart,
      pickup_time: pickupTime,
      customer_name: name.trim(),
      customer_phone: phoneE164,
    }
    setError(null)
    // Un instantaneu încă nerezolvat (alt drum decât montarea l-a lăsat):
    // identic → e aceeași comandă, se retrimite; diferit → întâi se rezolvă.
    const existing = readPickupPending(idemScope)
    if (existing) {
      if (!existing.resolved && existing.fingerprint === pickupFingerprint(payload)) {
        finalizingRef.current = true
        setPhase('sending')
        runAttempt(existing, false)
        return
      }
      setPendingRec(existing)
      setPrevious(existing.resolved ?? null)
      setUnknownKey('pk_unconfirmed')
      setPhase(existing.resolved ? 'previousFound' : 'unconfirmed')
      return
    }
    finalizingRef.current = true
    setPhase('sending')
    runAttempt(newPickupPendingRecord(idempotencyKeyRef.current, payload), false)
  }

  const panelActive = phase === 'unconfirmed' || phase === 'resolving' || phase === 'previousFound'
  const prevItemsChanged = pendingRec != null && cartItemsFp !== pendingRec.itemsFingerprint
  // Pe un instantaneu VECHI (>6 h de la ultima trimitere) oaspetele poate
  // porni o comandă nouă și cu un coș identic — altfel n-ar mai putea
  // recomanda aceleași produse în același tab (vechimea nu rotește singură).
  const offerNewOrder = prevItemsChanged || (pendingRec != null && isPickupPendingStale(pendingRec))
  const panelMessage =
    phase === 'previousFound' && previous
      ? Tf(lang, 'pk_previous_placed', { id: previous.short_id })
      : phase === 'resolving'
        ? T(lang, resolvingChanged ? 'pk_checking_previous' : 'pk_confirming')
        : T(lang, unknownKey)
  // Caseta primește focusul la fiecare schimbare a ei (a11y, recenzia #414).
  useEffect(() => {
    if (panelActive) pendingBoxRef.current?.focus()
  }, [panelActive, phase])

  return (
    <div
      onClick={requestClose}
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(26,18,8,0.55)',
        display: 'flex',
        alignItems: 'flex-end',
        justifyContent: 'center',
        zIndex: 150,
      }}
    >
      <div
        ref={panelRef}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={T(lang, 'pk_title')}
        tabIndex={-1}
        style={{
          background: PUB.bg,
          borderRadius: '20px 20px 0 0',
          width: '100%',
          maxWidth: 480,
          maxHeight: '90vh',
          display: 'flex',
          flexDirection: 'column',
          outline: 'none',
        }}
      >
        <FocusTrap />
        <div
          style={{
            width: 40,
            height: 4,
            borderRadius: 2,
            background: PUB.borderStrong,
            margin: '10px auto 0',
          }}
        />
        <div style={{ padding: '20px 22px 14px', flex: 1, overflowY: 'auto' }}>
          <div
            style={{
              fontFamily: theme.fonts.heading,
              fontSize: 22,
              fontWeight: 600,
              color: PUB.text,
              marginBottom: 6,
              letterSpacing: '-0.01em',
            }}
          >
            {T(lang, 'pk_title')}
          </div>
          <div style={{ fontSize: 13, color: PUB.text2, marginBottom: 20 }}>
            {T(lang, 'pk_pay_note')}
          </div>

          {panelActive && pendingRec ? (
            // Instantaneul TRIMIS, nu coșul de acum: retrimiterea pleacă cu el.
            // Inline (nu window.confirm — iOS PWA). Grup etichetat de mesaj,
            // NU alertdialog (era un dialog în dialogul modal, fără focus):
            // focusul intră în casetă la fiecare schimbare a ei.
            // Fără total: suma din telefon e DINAINTEA Happy Hour (aplicat la
            // COMMIT, mig 077) și comanda nu e încă confirmată — un „Total”
            // aici ar fi o cifră pe care n-o plătește nimeni.
            <div
              ref={pendingBoxRef}
              role="group"
              tabIndex={-1}
              aria-labelledby={panelMsgId}
              style={{
                outline: 'none',
                padding: '14px 16px',
                background: PUB.surface,
                border: `1.5px solid ${PUB.borderStrong}`,
                borderRadius: 12,
                marginBottom: 16,
              }}
            >
              <div
                id={panelMsgId}
                style={{ fontSize: 14, fontWeight: 600, color: PUB.text, lineHeight: 1.5, marginBottom: 10 }}
              >
                {panelMessage}
                {phase === 'previousFound' && offerNewOrder && (
                  <div style={{ marginTop: 6, fontWeight: 500 }}>{T(lang, 'pk_prev_question')}</div>
                )}
              </div>
              {phase !== 'previousFound' && (
                <div style={{ fontSize: 13, color: PUB.text2, lineHeight: 1.55 }}>
                  <ul style={{ margin: '0 0 6px', paddingLeft: 18 }}>
                    {pendingRec.payload.cart.map((line) => (
                      <li key={line._key}>
                        {line.quantity}× {line.product_name_snapshot}
                      </li>
                    ))}
                  </ul>
                  {pendingRec.payload.pickup_time && (
                    <div>
                      {T(lang, 'pk_come_at')} {formatTimeInZone(pendingRec.payload.pickup_time, tz)}
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : (
            <>
          <div style={{ marginBottom: 16 }}>
            <label
              htmlFor={nameId}
              style={{
                display: 'block',
                fontSize: 12,
                fontWeight: 600,
                color: PUB.text2,
                marginBottom: 6,
              }}
            >
              {T(lang, 'pk_name')} *
            </label>
            <input
              id={nameId}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={T(lang, 'pk_name_ph')}
              autoComplete="name"
              style={{
                width: '100%',
                padding: '12px 14px',
                border: `1.5px solid ${PUB.border}`,
                borderRadius: 10,
                // 16px: sub 16px Safari pe iOS mărește pagina la focus.
                fontSize: 16,
                fontFamily: theme.fonts.body,
                background: PUB.surface,
                color: PUB.text,
                outline: 'none',
                boxSizing: 'border-box',
              }}
            />
          </div>

          <div style={{ marginBottom: 16 }}>
            <label
              htmlFor={phoneId}
              style={{
                display: 'block',
                fontSize: 12,
                fontWeight: 600,
                color: PUB.text2,
                marginBottom: 6,
              }}
            >
              {T(lang, 'reserve_phone')}
            </label>
            <PhoneInput
              inputId={phoneId}
              cc={phoneCc}
              national={phone}
              onCcChange={setPhoneCc}
              onNationalChange={setPhone}
              lang={lang}
              placeholder="07XX XXX XXX"
              inputStyle={{
                padding: '12px 14px',
                border: `1.5px solid ${PUB.border}`,
                borderRadius: 10,
                fontSize: 16,
                fontFamily: theme.fonts.body,
                background: PUB.surface,
                color: PUB.text,
                outline: 'none',
                boxSizing: 'border-box',
              }}
              hintColor={PUB.text3}
            />
            <div style={{ fontSize: 11, color: PUB.text3, marginTop: 5 }}>
              {T(lang, 'pk_phone_hint')}
            </div>
          </div>

          {noCommonSlot ? (
            <div
              role="alert"
              style={{
                display: 'flex',
                gap: 8,
                padding: '12px 14px',
                background: PUB.surface,
                border: `1px solid ${PUB.border}`,
                borderRadius: 10,
                fontSize: 13,
                color: PUB.text2,
                marginBottom: 16,
                lineHeight: 1.5,
              }}
            >
              <Icon name="alert" size={18} />
              <span style={{ flex: 1, minWidth: 0 }}>
                {Tf(lang, 'pk_no_common_slot', { items: scheduleConflicts.join(', ') })}
              </span>
            </div>
          ) : slots.length > 0 ? (
            <div style={{ marginBottom: 16 }}>
              <div
                id={slotsLabelId}
                style={{
                  display: 'block',
                  fontSize: 12,
                  fontWeight: 600,
                  color: PUB.text2,
                  marginBottom: 8,
                }}
              >
                {T(lang, 'pk_come_at')} *
              </div>
              <div
                role="group"
                aria-labelledby={slotsLabelId}
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fill, minmax(80px, 1fr))',
                  gap: 8,
                }}
              >
                {openSlots.map((iso) => {
                  const label = formatTimeInZone(iso, tz)
                  const isSel = pickupTime === iso
                  // Selecția nu doar prin culoare (WCAG 1.4.1): bifă + `aria-pressed`;
                  // slotul ales e plin de accent cu text lizibil (accentul ca text
                  // pe nuanța lui avea sub 3:1 pe auriu).
                  return (
                    <button
                      key={iso}
                      type="button"
                      aria-pressed={isSel}
                      onClick={() => setPickupTime(iso)}
                      style={{
                        padding: '10px 6px',
                        border: `1.5px solid ${isSel ? accent : PUB.border}`,
                        background: isSel ? accent : PUB.surface,
                        color: isSel ? onAccent : PUB.text,
                        borderRadius: 8,
                        fontSize: 13,
                        fontWeight: isSel ? 700 : 500,
                        cursor: 'pointer',
                        fontFamily: theme.fonts.body,
                      }}
                    >
                      {isSel && (
                        <span aria-hidden="true" style={{ marginRight: 4 }}>
                          ✓
                        </span>
                      )}
                      {label}
                    </button>
                  )
                })}
              </div>
            </div>
          ) : (
            // Sensul („atenție”) stă în rol, nu în pictogramă: ea e decorativă.
            <div
              role="alert"
              style={{
                display: 'flex',
                gap: 8,
                padding: '12px 14px',
                background: PUB.surface,
                border: `1px solid ${PUB.border}`,
                borderRadius: 10,
                fontSize: 13,
                color: PUB.text2,
                marginBottom: 16,
                lineHeight: 1.5,
              }}
            >
              <Icon name="alert" size={18} />
              <span style={{ flex: 1, minWidth: 0 }}>{T(lang, 'pk_closed_banner')}</span>
            </div>
          )}

          {restaurant.pickup_settings?.instructions && (
            <div
              role="status"
              style={{
                display: 'flex',
                gap: 8,
                padding: '12px 14px',
                background: PUB.surface,
                border: `1px solid ${PUB.border}`,
                borderRadius: 10,
                fontSize: 12,
                color: PUB.text2,
                marginBottom: 16,
                lineHeight: 1.55,
              }}
            >
              <Icon name="info" size={18} />
              <span style={{ flex: 1, minWidth: 0 }}>
                {restaurant.pickup_settings.instructions}
              </span>
            </div>
          )}
            </>
          )}

          {error && (
            <div
              role="alert"
              style={{
                padding: '10px 14px',
                background: PUB.surface,
                border: `1.5px solid ${errorInk}`,
                borderRadius: 8,
                fontSize: 13,
                fontWeight: 600,
                color: errorInk,
                marginBottom: 14,
              }}
            >
              {error}
            </div>
          )}
        </div>

        <div
          style={{
            // Deasupra barei de home a iPhone-ului (viewport-fit=cover în index.html).
            padding: '14px 22px calc(22px + env(safe-area-inset-bottom, 0px))',
            borderTop: `1px solid ${PUB.border}`,
            background: PUB.bg,
          }}
        >
          {refused ? (
            <button
              type="button"
              onClick={requestClose}
              style={{
                width: '100%',
                padding: '15px',
                background: 'transparent',
                color: PUB.text,
                border: `1.5px solid ${PUB.borderStrong}`,
                borderRadius: 12,
                fontFamily: theme.fonts.body,
                fontSize: 15,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              {T(lang, 'reserve_back_to_menu')}
            </button>
          ) : phase === 'unconfirmed' || phase === 'resolving' ? (
            <button
              type="button"
              disabled={phase === 'resolving'}
              onClick={retryPending}
              style={{
                width: '100%',
                padding: '15px',
                background: phase === 'resolving' ? PUB.surface : accent,
                color: phase === 'resolving' ? PUB.text3 : onAccent,
                border: phase === 'resolving' ? `1.5px solid ${PUB.border}` : 'none',
                borderRadius: 12,
                fontFamily: theme.fonts.body,
                fontSize: 15,
                fontWeight: 700,
                cursor: phase === 'resolving' ? 'not-allowed' : 'pointer',
              }}
            >
              {phase === 'resolving' ? T(lang, 'sending') : T(lang, 'pk_unconfirmed_retry')}
            </button>
          ) : phase === 'previousFound' && previous && pendingRec ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <button
                type="button"
                onClick={() => void commitPlaced(previous, pendingRec, true, true)}
                style={{
                  width: '100%',
                  padding: '15px',
                  background: accent,
                  color: onAccent,
                  border: 'none',
                  borderRadius: 12,
                  fontFamily: theme.fonts.body,
                  fontSize: 15,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                {offerNewOrder ? T(lang, 'pk_prev_discard_cart') : T(lang, 'pk_prev_ok')}
              </button>
              {offerNewOrder && (
                <button
                  type="button"
                  onClick={keepCartForNewOrder}
                  style={{
                    width: '100%',
                    padding: '15px',
                    background: 'transparent',
                    color: PUB.text,
                    border: `1.5px solid ${PUB.borderStrong}`,
                    borderRadius: 12,
                    fontFamily: theme.fonts.body,
                    fontSize: 15,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  {T(lang, 'pk_prev_keep_cart')}
                </button>
              )}
            </div>
          ) : (
            <button
              disabled={submitBlocked}
              onClick={submitOrder}
              style={{
                width: '100%',
                padding: '15px',
                // Blocat → suprafață + text secundar (alb pe borderStrong avea ~1,6:1);
                // activ → textul lizibil peste accent, nu alb fix.
                background: submitBlocked ? PUB.surface : accent,
                color: submitBlocked ? PUB.text3 : onAccent,
                border: submitBlocked ? `1.5px solid ${PUB.border}` : 'none',
                borderRadius: 12,
                fontFamily: theme.fonts.body,
                fontSize: 15,
                fontWeight: 700,
                cursor: submitBlocked ? 'not-allowed' : 'pointer',
                boxShadow: submitBlocked ? 'none' : `0 4px 14px ${accent}55`,
              }}
            >
              {submitting
                ? T(lang, 'sending')
                : `${T(lang, 'qc_send_order')} · ${fmtPrice(cartTotal, currency, lang)}`}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

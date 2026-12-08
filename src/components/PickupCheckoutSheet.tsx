// PickupCheckoutSheet — extras din PublicMenuPage pentru code-splitting.
// Lazy-loaded: apare doar când utilizatorul deschide checkout-ul de pickup.
import { useState, useMemo, useRef, useEffect, useId } from 'react'
import { FocusTrap } from './ui/FocusTrap'
import { useBodyScrollLock } from '../hooks/useBodyScrollLock'
import {
  createOrder,
  getOrderPublicStatus,
  getPickupIdempotencyKey,
  rotatePickupIdempotencyKey,
  serverOrderTotal,
} from '../lib/orders'
import { buildPickupSlots } from '../lib/pickupSlots'
import { formatTimeInZone, safeTimeZone } from '../lib/dates'
import type { CartItem } from '../lib/orders'
import { fmtPrice, type MenuCurrency } from '../lib/currency'
import type { Restaurant } from '../lib/qr'
import type { MenuTheme } from '../lib/themes'
import { legibleOn, readableTextOn } from '../lib/themes'
import PhoneInput from './PhoneInput'
import { DEFAULT_CALLING_CODE, toE164 } from '../lib/phone'
import { T } from '../lib/publicMenuStrings'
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
  // Moneda meniului (mig 205) — default RON, ca la call-site-urile istorice.
  currency?: MenuCurrency
  // Limba aleasă de oaspete — toate textele sheet-ului. NU decide prefixul
  // implicit al telefonului (PH-4, lib/phone.ts).
  lang?: string
}

// Cât așteaptă confirmarea „Comanda a fost plasată” după totalul de server.
// Comanda E creată deja (cheia e rotită): peste prag cădem pe totalul întors
// de create_order, nu ținem oaspetele pe „Se trimite”.
const SERVER_TOTAL_WAIT_MS = 4000

// Plafonul lui create_order (recenzia #414). supabase-js n-are timeout pe
// `rpc`, iar din #414 foaia NU se poate închide cât cererea e în zbor — fără
// plafon, o conexiune agățată (Wi-Fi captiv, tunel QUIC mort) ține oaspetele
// pe „Se trimite” fără nicio ieșire. 20 s: create_order e sub o secundă pe
// rețea bună, iar pe 3G slab un singur RTT + COMMIT cu triggerele amânate
// (Happy Hour 077, tichete 227) rămâne sub câteva secunde; la 20 s cererea e
// practic pierdută, dar plafonul nu taie o comandă lentă-dar-vie. La depășire
// eroarea e de clasa REȚEA (aceeași cheie, deci retrimiterea e dedup-uită pe
// server dacă prima a ajuns totuși), iar un răspuns întârziat e IGNORAT.
const CREATE_ORDER_CEILING_MS = 20_000

/** Marcajul intern al depășirii plafonului: `network-error` e recunoscut de
 *  detecția unică (lib/networkError), deci textul oaspetelui e cel de rețea. */
const CREATE_ORDER_TIMEOUT_MESSAGE = 'network-error: create_order timeout'

/**
 * Totalul de plătit la ridicare, confirmat de server (lotul C8b). Happy Hour
 * se aplică la COMMIT (trigger amânat, mig 077), deci create_order întoarce
 * suma DINAINTEA reducerii (contract mig 191, HH1). O comandă pickup n-are
 * sesiune de masă, deci get_order_public_status întoarce payload-ul COMPLET
 * (mig 092). UN singur apel; orice eșec sau depășire → `fallback`. Nu aruncă.
 */
async function confirmedOrderTotal(orderId: string, fallback: number): Promise<number> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), SERVER_TOTAL_WAIT_MS)
    })
    const status = await Promise.race([getOrderPublicStatus(orderId, null), timeout])
    return serverOrderTotal(status) ?? fallback
  } catch {
    return fallback
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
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
  currency = 'RON',
  lang = 'ro',
}: PickupCheckoutProps) {
  useBodyScrollLock(true)
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  // PH-4: prefixul VIZIBIL, implicit +40. `<string>` explicit (capcana `as const`).
  const [phoneCc, setPhoneCc] = useState<string>(DEFAULT_CALLING_CODE)
  const [pickupTime, setPickupTime] = useState<string>('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Refuz definitiv (ux-guest-10): localul nu primește comenzi cu ridicare —
  // Planul 1 sau downgrade. Din mig 309 pagina publică nu mai arată ridicarea
  // fără `pickup_orders`, deci refuzul ajunge aici doar când planul a coborât
  // între încărcarea paginii și trimitere, sau pe o bază fără 309. Foaia nu mai
  // oferă „Trimite", doar întoarcerea la meniu.
  const [refused, setRefused] = useState(false)
  // Etichetele vizibile numesc câmpurile (înainte erau doar text deasupra lor).
  const nameId = useId()
  const phoneId = useId()
  const slotsLabelId = useId()
  const onAccent = readableTextOn(accent, PUB.text)
  // Roșul erorii, lizibil pe suprafața casetei în orice temă.
  const errorInk = legibleOn(theme.colors.error, PUB.surface)
  // Cheie de idempotență PERSISTATĂ (sessionStorage per restaurant): retry-urile
  // după un răspuns pierdut refolosesc aceeași cheie chiar dacă sheet-ul a fost
  // închis/redeschis sau pagina reîncărcată → serverul dedup-uiește, fără comenzi
  // duplicate (audit v3 FC-01 — înainte cheia murea cu sheet-ul).
  const idemScope = String(restaurant.slug ?? restaurant.id ?? 'pickup')
  const idempotencyKeyRef = useRef<string>(getPickupIdempotencyKey(idemScope))

  // De la „Trimite” până la onSuccess (create_order în zbor + citirea totalului
  // de server, ≤ SERVER_TOTAL_WAIT_MS) foaia NU se poate închide (recenzia
  // CodeRabbit pe #414). Închisă cât create_order e în zbor, comanda ar exista
  // pe server fără nicio confirmare, cu coșul încă plin — iar o retrimitere cu
  // coșul EDITAT ar fi dedup-uită pe comanda veche (aceeași cheie), pierzând
  // tăcut modificarea. Închisă în timpul citirii, confirmarea întârziată ar
  // goli alt coș. Eșecul redeschide închiderea (catch).
  const finalizingRef = useRef(false)
  // Foaia demontată de PĂRINTE după ce serverul a acceptat comanda (ex.
  // refreshMenu care stinge ridicarea): succesul SE PROPAGĂ oricum — comanda
  // există, deci părintele trebuie să arate confirmarea și să golească coșul.
  // Sărim doar citirea totalului (cade pe totalul întors de create_order).
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  // Semantică de dialog modal (paritate cu QrCartSheet/ProductSheet): Escape
  // închide, focusul intră în panou la deschidere și se restaurează la închidere.
  const panelRef = useRef<HTMLDivElement>(null)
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

  const submitBlocked = submitting || blocked || (slots.length > 0 && !pickupTime)

  async function submitOrder() {
    if (blocked) return
    if (slots.length === 0) {
      setError(T(lang, 'pk_closed_now'))
      return
    }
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
    if (!pickupTime) {
      setError(T(lang, 'err_pickup_time_missing'))
      return
    }

    setSubmitting(true)
    setError(null)
    finalizingRef.current = true
    let ceilingTimer: ReturnType<typeof setTimeout> | undefined
    try {
      // Cursă cu plafonul: la depășire `Promise.race` s-a decis deja, deci un
      // răspuns întârziat al cererii abandonate nu mai ajunge NICIODATĂ la
      // rotație/onSuccess (iar o respingere întârziată nu e „unhandled” —
      // race-ul i-a atașat handler).
      const ceiling = new Promise<never>((_, reject) => {
        ceilingTimer = setTimeout(
          () => reject(new Error(CREATE_ORDER_TIMEOUT_MESSAGE)),
          CREATE_ORDER_CEILING_MS,
        )
      })
      const created = createOrder({
        restaurant_id: restaurant.id,
        source: 'pickup',
        table_id: null,
        qr_token_id: null,
        notes: null,
        cart,
        idempotency_key: idempotencyKeyRef.current,
        pickup_time: pickupTime || null,
        customer_name: name.trim(),
        customer_phone: phoneE164,
      })
      const result = await Promise.race([created, ceiling])
      clearTimeout(ceilingTimer)
      // Totalul de plătit la ridicare e al SERVERULUI (lotul C8b): create_order
      // întoarce suma DINAINTEA reducerii, Happy Hour se aplică la COMMIT.
      // confirmedOrderTotal nu aruncă: orice eșec/depășire → totalul întors.
      // Demontată între timp → fără citire, dar NICIODATĂ fără onSuccess:
      // serverul a acceptat comanda.
      const total = mountedRef.current
        ? await confirmedOrderTotal(result.id, Number(result.total))
        : Number(result.total)
      // Rotația stă IMEDIAT înaintea lui onSuccess (care golește coșul salvat,
      // #396), sincron, fără niciun await între ele (recenzia CodeRabbit pe
      // #414): o reîncărcare în timpul citirii de mai sus reînvie coșul cu
      // cheia VECHE, deci retrimiterea e dedup-uită de server, nu o comandă
      // nouă. Rotită înainte de citire, coșul reînviat pleca cu o cheie nouă =
      // comandă DUBLĂ. Rotația rămâne necesară: dacă părintele lasă foaia
      // montată, a doua comandă nu trebuie dedup-uită pe aceeași cheie.
      idempotencyKeyRef.current = rotatePickupIdempotencyKey(idemScope)
      finalizingRef.current = false
      onSuccess(result.short_id, pickupTime || null, total)
    } catch (err) {
      clearTimeout(ceilingTimer)
      // Fără rotație și pe depășirea plafonului: retrimiterea pleacă cu
      // ACEEAȘI cheie, deci dacă cererea abandonată a ajuns totuși, serverul
      // întoarce comanda existentă în loc să creeze una nouă.
      finalizingRef.current = false
      console.error('[PickupCheckout] error:', err)
      // Hint-urile din create_order (mig 191) + gate-ul de plan (mig 290) +
      // mesajele brute → text în limba oaspetelui (lib/guestErrors); niciodată
      // textul serverului.
      const key = guestErrorKey(err, PICKUP_ERROR_OPTS)
      setError(T(lang, key))
      setRefused(isPickupRefusal(key))
      if (isStaleMenuGuestError(err)) onStaleMenu?.()
      setSubmitting(false)
    }
  }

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

          {slots.length > 0 ? (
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
                {slots.map((iso) => {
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
            <div
              style={{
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
              ⚠️ {T(lang, 'pk_closed_banner')}
            </div>
          )}

          {restaurant.pickup_settings?.instructions && (
            <div
              style={{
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
              ℹ️ {restaurant.pickup_settings.instructions}
            </div>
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
          ) : (
            <button
              disabled={submitBlocked}
              onClick={() => void submitOrder()}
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
                : `${T(lang, 'qc_send_order')} · ${fmtPrice(cartTotal, currency)}`}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

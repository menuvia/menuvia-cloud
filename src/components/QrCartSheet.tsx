// QrCartSheet — coșul la masă (QR flow), redesign „Masa ta".
// Extras din QrMenuPage pentru code-splitting; lazy-loaded.
// Vizual aliniat la mockup: header „Masa ta", secțiune ÎN COȘ · DE TRIMIS cu
// thumbnail-uri, RECOMANDATE ALĂTURI pe orizontală, CTA cu prețul în buton.
// Folosește tokens-urile temei (PUB/accent) — fără hex hardcodat. Motion prin
// clasele din animations.css (reduced-motion respectat global).
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { FocusTrap } from './ui/FocusTrap'
import { useBodyScrollLock } from '../hooks/useBodyScrollLock'
import type { CartItem, OrderConfirmationPayload } from '../lib/orders'
import { MAX_LINE_QTY, MAX_ORDER_NOTE } from '../lib/orders'
import type { Category, HappyHourRule, Product } from '../lib/qr'
import { happyHourCoversProduct, hasMandatoryModifierGroups } from '../lib/qr'
import { cartIssueCounts, cartIssueNoticeKey, cartLineIssue } from '../lib/cartReconcile'
import { editableLineProduct } from '../lib/cartEdit'
import {
  allergenBlocksOffer,
  allergenConflicts,
  allergensUnconfirmed,
  EMPTY_ALLERGEN_FILTER,
  type AllergenFilterState,
} from '../lib/allergenFilter'
import { AllergenMark, CartLineAllergens } from './menu/AllergenFilter'
import { AllergenNames } from './menu/AllergenNames'
import { fmtPrice, type MenuCurrency } from '../lib/currency'
import { thumbUrlFor } from '../lib/images'
import { monogramOf } from '../lib/monogram'
import { T } from '../lib/publicMenuStrings'
import { Tf } from '../lib/guestI18n'
import { legibleOn, readableTextOn } from '../lib/themes'
import { formatTimeInZone } from '../lib/dates'
import { customUpsellMessage } from '../lib/upsellMessage'

interface PUBColors {
  bg: string
  surface: string
  text: string
  text2: string
  text3: string
  border: string
  borderStrong: string
  /** `theme.colors.error` (hex) — eroarea trimiterii + avertismentul de alergeni. */
  error: string
}

export interface QrCartSheetProps {
  cart: CartItem[]
  cartTotal: number
  notes: string
  submitting: boolean
  submitError: string | null
  categories: Category[]
  checkoutSuggestionSettings:
    | {
        enabled: boolean
        max_suggestions?: number
        message?: string
      }
    | null
    | undefined
  PUB: PUBColors
  accent: string
  accentGradient: string
  onClose: () => void
  onNotesChange: (v: string) => void
  onUpdateQty: (key: string, delta: number) => void
  onRemove: (key: string) => void
  onLineTotal: (item: CartItem) => number
  onSubmit: (notes: string) => void
  onOpenProduct: (product: Product) => void
  onAddToCart: (item: CartItem) => void
  /** Lotul C8d: redeschide linia în fișa produsului (opțiuni, extra-uri,
   *  cantitate, mențiune). Foaia se închide întâi (persistă nota), apoi
   *  părintele deschide fișa în modul de editare. Lipsă = fără „Modifică”. */
  onEditLine?: (item: CartItem) => void
  /** Moneda meniului (mig 205/206) — default 'RON'. */
  currency?: MenuCurrency
  /** Filtrul de alergeni al oaspetelui (lotul C8d): sugestiile urmează
   *  contractul listei — pe „ascunde” nu se oferă produsele cu conflict,
   *  altfel apar estompate cu „Conține: …”. Lipsă = fără filtru. */
  allergenFilter?: AllergenFilterState
  // Opțional — modul „Masa ta" complet: comenzi deja trimise (La bucătărie) +
  // plata mesei. Dacă lipsesc, sheet-ul rămâne coș simplu (backward-compatible).
  sentOrders?: OrderConfirmationPayload[]
  tableTotal?: number
  onPayTable?: () => void
  payDisabled?: boolean
  payLabel?: string
  /** Split pe itemi (mig 229): deschide selecția „plătește partea ta". */
  onPaySplit?: () => void
  /** Limba aleasă de oaspete în meniu — default 'ro'. */
  lang?: string
  /** Limba în care scrie localul (mesajul lui de sugestie e în ea). */
  baseLang?: string
  /** Fusul localului, BRUT din proiecția QR (mig 326) — ora comenzilor trimise.
   *  Lipsă (bază fără 326) sau invalid → București (`formatTimeInZone`). */
  timeZone?: string
  /** Regulile Happy Hour active acum (public_happy_hour_now) — DOAR pentru
   *  nota „se aplică la trimitere”; totalul coșului rămâne prețul întreg,
   *  reducerea o calculează serverul la COMMIT (lotul C8b). Părintele trimite
   *  regulile RE-citite la deschiderea coșului (useHappyHourNow `cartRules`),
   *  nu pe cele de la scanare; listă goală = fără notă. */
  happyHour?: HappyHourRule[]
  /** Meniul s-a încărcat CU SUCCES (recenzia pe #396): atunci un meniu gol e
   *  meniul de acum și liniile din coș se marchează `unavailable`, nu se
   *  trimit. Lipsă = comportamentul vechi (gol = meniu încă necunoscut). */
  menuLoaded?: boolean
}

// Eyebrow mic, all-caps, cu tracking — etichetă de secțiune.
function sectionLabelStyle(color: string): CSSProperties {
  return {
    fontFamily: 'DM Sans, sans-serif',
    fontSize: 11,
    fontWeight: 700,
    letterSpacing: '0.12em',
    textTransform: 'uppercase',
    color,
  }
}

// Produs fără poză: inițiala lui, pe gradientul temei (tiparul din ProductCard).
function Monogram({ name, size, color }: { name: string; size: number; color: string }) {
  return (
    <span
      style={{
        fontFamily: 'Fraunces, Georgia, serif',
        fontSize: size,
        fontWeight: 600,
        color,
        opacity: 0.4,
        lineHeight: 1,
      }}
    >
      {monogramOf(name)}
    </span>
  )
}

export default function QrCartSheet({
  cart,
  cartTotal,
  notes,
  submitting,
  submitError,
  categories,
  checkoutSuggestionSettings,
  PUB,
  accent,
  accentGradient,
  onClose,
  onNotesChange,
  onUpdateQty,
  onRemove,
  onLineTotal,
  onSubmit,
  onOpenProduct,
  onAddToCart,
  onEditLine,
  currency = 'RON',
  sentOrders,
  tableTotal,
  onPayTable,
  payDisabled = false,
  payLabel,
  onPaySplit,
  lang = 'ro',
  allergenFilter = EMPTY_ALLERGEN_FILTER,
  baseLang = 'ro',
  timeZone,
  happyHour,
  menuLoaded = false,
}: QrCartSheetProps) {
  const hasSent = (sentOrders?.length ?? 0) > 0
  // Index produs → pentru thumbnail-uri în rândurile de coș.
  useBodyScrollLock(true)
  const productById = useMemo(() => {
    const map = new Map<string, Product>()
    for (const c of categories) {
      for (const p of c.products ?? []) map.set(p.id, p)
    }
    return map
  }, [categories])

  // Recomandate alături — întâi împerecherile CURATE de restaurant (produsele
  // legate explicit de ce e în coș, mig 164), apoi fallback pe categorii
  // neacoperite. Împerecherile sunt alegeri intenționate ale localului ("la
  // burger merge un cartof + o bere"), deci bat heuristica de categorie.
  const suggestions = useMemo<Product[]>(() => {
    if (!(checkoutSuggestionSettings?.enabled ?? false)) return []
    const maxSugg = checkoutSuggestionSettings?.max_suggestions ?? 4
    const cartProductIds = new Set(cart.map((c) => c.product_id))
    const out: Product[] = []
    const seen = new Set<string>()

    // Adaugă un produs candidat dacă e valid (nu e în coș, nu-i deja sugerat,
    // nu-i sold-out/draft) și mai e loc. Întoarce true dacă l-a adăugat.
    const tryPush = (prod: Product | undefined): boolean => {
      if (!prod || out.length >= maxSugg) return false
      if (prod.is_sold_out || prod.is_draft) return false
      // Lotul C8d: un produs pe care oaspetele l-a ASCUNS din meniu nu i se
      // oferă la un tap în coș (următorul candidat îi ia locul).
      if (allergenBlocksOffer(prod.allergens, allergenFilter)) return false
      if (cartProductIds.has(prod.id) || seen.has(prod.id)) return false
      seen.add(prod.id)
      out.push(prod)
      return true
    }

    // 1) Împerecheri curate: produsele pe care localul le-a legat de itemele din
    //    coș, în ordinea lor de afișare. Prioritate maximă.
    for (const item of cart) {
      if (out.length >= maxSugg) break
      const prod = productById.get(item.product_id)
      if (!prod) continue
      const paired = [...(prod.pairings ?? [])].sort((a, b) => a.display_order - b.display_order)
      for (const pr of paired) {
        if (out.length >= maxSugg) break
        tryPush(productById.get(pr.paired_product_id))
      }
    }

    // 2) Fallback: produse din categorii neacoperite de coș (heuristica veche),
    //    ca să umplem până la maxSugg dacă împerecherile nu ajung.
    if (out.length < maxSugg) {
      const cartCategoryIds = new Set(
        cart.map((item) => productById.get(item.product_id)?.category_id).filter(Boolean),
      )
      for (const cat of categories) {
        if (out.length >= maxSugg) break
        if (cartCategoryIds.has(cat.id)) continue
        for (const prod of cat.products ?? []) {
          if (out.length >= maxSugg) break
          tryPush(prod)
        }
      }
    }
    return out
  }, [categories, cart, checkoutSuggestionSettings, productById, allergenFilter])

  const suggestionMsg =
    // Mesajul personalizat al localului e scris în limba lui (de regulă
    // română) — oaspetele străin primește textul tradus implicit.
    (lang === baseLang ? customUpsellMessage(checkoutSuggestionSettings?.message, baseLang) : undefined) ??
    T(lang, 'qc_upsell')

  // OPT-2: nota pentru bucătărie e stare LOCALĂ cât timp sheet-ul e deschis —
  // fiecare tastă re-randa altfel întreaga pagină de meniu din spatele
  // sheet-ului (părintele ținea state-ul). Părintele rămâne sursa de adevăr
  // între deschideri: primește valoarea la close/submit prin onNotesChange.
  const [localNotes, setLocalNotes] = useState(notes)

  function handleClose(): void {
    onNotesChange(localNotes)
    onClose()
  }

  // Semantică de dialog modal (paritate cu ProductSheet): focus pe butonul de
  // închidere la deschidere, restaurare la închidere + Escape → handleClose
  // (persistă nota, ca și backdrop-ul). Ref pentru a evita închiderea stale.
  const closeBtnRef = useRef<HTMLButtonElement>(null)
  const onCloseRef = useRef(handleClose)
  onCloseRef.current = handleClose
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null
    closeBtnRef.current?.focus()
    function onKeyDown(e: KeyboardEvent): void {
      if (e.key === 'Escape') onCloseRef.current()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      prev?.focus()
    }
  }, [])

  function handleAddSuggestion(s: Product): void {
    // Minim efectiv > 0 (is_required SAU min_select > 0) → quick-add interzis;
    // serverul respinge sub minim (mig 191), deci deschidem ProductSheet.
    const hasRequired = hasMandatoryModifierGroups(s.modifier_groups)
    if (hasRequired) {
      handleClose()
      onOpenProduct(s)
      return
    }
    onAddToCart({
      _key: crypto.randomUUID(),
      product_id: s.id,
      product_name_snapshot: s.name,
      unit_price_snapshot: s.price,
      quantity: 1,
      selected_modifiers: [],
      notes: null,
      upsell_source: 'checkout_suggestion',
    })
  }

  // mig 313 + lotul O4a: o linie care nu mai corespunde meniului de acum
  // (produs epuizat sau scos, opțiuni/extra-uri care nu mai sunt valabile,
  // grup devenit obligatoriu) blochează trimiterea până e scoasă — serverul ar
  // respinge-o oricum, dar oaspetele trebuie să vadă CARE linie.
  const issueCounts = cartIssueCounts(cart, productById, menuLoaded)
  const soldOutInCart = issueCounts.sold_out
  const changedInCart = issueCounts.unavailable + issueCounts.options_changed
  const canSubmit = cart.length > 0 && !submitting && soldOutInCart === 0 && changedInCart === 0
  // Happy Hour acoperă o linie din coș: totalul de mai jos e prețul întreg,
  // reducerea o aplică serverul la trimitere — nota explică diferența pe care
  // oaspetele o vede apoi pe ecranul de urmărire (lotul C8b). Fără sumă.
  const rules = happyHour ?? []
  const cartHasHappyHour =
    rules.length > 0 &&
    cart.some((item) => {
      const prod = productById.get(item.product_id)
      return prod != null && happyHourCoversProduct(prod, rules)
    })
  // O SINGURĂ cale de trimitere, cu aceeași gardă pentru CTA și pentru
  // „Reîncearcă” din eroare: altfel reîncercarea trimitea un coș cu produs
  // epuizat (sau a doua oară, în timpul trimiterii).
  const submitIfAllowed = (): void => {
    if (canSubmit) onSubmit(localNotes)
  }
  // Accentul vine din Setări (7 culori) sau din temă: textul PESTE el și accentul
  // folosit ca TEXT trec AA prin calcul (alb fix pe auriu = 2,66:1).
  const onAccent = readableTextOn(accent, PUB.text)
  const accentInk = legibleOn(accent, PUB.bg)
  const accentInkOnSurface = legibleOn(accent, PUB.surface)
  // Roșul erorii, lizibil și pe tema dark (#c0392b pe fundal închis = 3,5:1).
  const errorInk = legibleOn(PUB.error, PUB.surface)

  return (
    <div
      onClick={handleClose}
      className="animate-backdrop"
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(26,18,8,0.45)',
        display: 'flex',
        alignItems: 'flex-end',
        justifyContent: 'center',
        zIndex: 100,
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="animate-sheet"
        role="dialog"
        aria-modal="true"
        aria-label={T(lang, 'qc_title')}
        style={{
          background: PUB.bg,
          borderRadius: '22px 22px 0 0',
          width: '100%',
          maxWidth: 480,
          maxHeight: '88vh',
          overflowY: 'auto',
          WebkitOverflowScrolling: 'touch',
          // CTA-ul e ultimul element: îl ridicăm deasupra barei de home a iPhone-ului.
          padding: '8px 20px calc(28px + env(safe-area-inset-bottom, 0px))',
          display: 'flex',
          flexDirection: 'column',
          gap: 16,
          position: 'relative',
          boxShadow: '0 -10px 40px rgba(26,18,8,0.18)',
        }}
      >
        <FocusTrap />
        {/* Drag handle */}
        <div
          style={{
            width: 40,
            height: 4,
            borderRadius: 2,
            background: PUB.borderStrong,
            margin: '8px auto 0',
            flexShrink: 0,
          }}
        />

        {/* X close — afordanță explicită (cerere UX) */}
        <button
          type="button"
          ref={closeBtnRef}
          onClick={handleClose}
          aria-label={T(lang, 'close')}
          className="pressable"
          style={{
            position: 'absolute',
            top: 12,
            right: 12,
            width: 40,
            height: 40,
            borderRadius: '50%',
            border: `1px solid ${accent}`,
            background: PUB.bg,
            color: PUB.text,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            cursor: 'pointer',
            zIndex: 3,
            boxShadow: '0 2px 8px rgba(26,18,8,0.18)',
          }}
        >
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>

        {/* Header — „Masa ta" */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 2 }}>
          <h2
            style={{
              fontFamily: 'Fraunces, Georgia, serif',
              fontSize: 28,
              fontWeight: 600,
              color: PUB.text,
              margin: 0,
              lineHeight: 1.1,
            }}
          >
            {T(lang, 'qc_title')}
          </h2>
          <div
            style={{
              fontFamily: 'Fraunces, Georgia, serif',
              fontStyle: 'italic',
              fontSize: 14,
              color: PUB.text2,
            }}
          >
            {T(lang, 'qc_subtitle')}
          </div>
        </div>

        {/* Secțiune: LA BUCĂTĂRIE (comenzi deja trimise în sesiune) */}
        {hasSent && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={sectionLabelStyle(PUB.text2)}>
              {T(lang, 'qc_at_kitchen')} · {sentOrders?.length}
            </div>
            {sentOrders?.map((o) => (
              <div
                key={o.id}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 10,
                  background: PUB.surface,
                  border: `1px solid ${PUB.border}`,
                  borderRadius: 12,
                  padding: '10px 14px',
                }}
              >
                <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
                  <span
                    style={{
                      fontFamily: 'DM Sans, sans-serif',
                      fontSize: 12,
                      fontWeight: 700,
                      letterSpacing: '0.04em',
                      color: PUB.text2,
                    }}
                  >
                    #{o.short_id} ·{' '}
                    {formatTimeInZone(o.created_at, timeZone)}
                  </span>
                  <span style={{ fontSize: 12, color: PUB.text3, fontStyle: 'italic' }}>
                    {T(lang, 'qc_sent_to_kitchen')}
                  </span>
                </div>
                <span
                  style={{
                    fontFamily: 'Fraunces, Georgia, serif',
                    fontWeight: 600,
                    color: PUB.text,
                    flexShrink: 0,
                  }}
                >
                  {fmtPrice(o.total, currency, lang)}
                </span>
              </div>
            ))}
          </div>
        )}

        {/* Secțiune: ÎN COȘ · DE TRIMIS */}
        {cart.length > 0 && (
          <div style={sectionLabelStyle(accentInk)}>{T(lang, 'qc_in_cart')}</div>
        )}

        {cart.length === 0 && (
          <div style={{ fontSize: 13, color: PUB.text2, padding: '8px 0 4px', lineHeight: 1.5 }}>
            {hasSent
              ? T(lang, 'qc_empty_more')
              : T(lang, 'qc_empty')}
          </div>
        )}

        <div style={{ display: 'flex', flexDirection: 'column' }}>
          {cart.map((item) => {
            const prod = productById.get(item.product_id)
            const lineIssue = cartLineIssue(item, productById, menuLoaded)
            // „+” n-are sens pe o linie care trebuie scoasă, nici peste
            // plafonul serverului pe linie (OPT-13).
            const plusBlocked = lineIssue !== null || item.quantity >= MAX_LINE_QTY
            // Personalizările item-ului (modificatori + extra), afișate discret
            // sub nume — clientul trebuie să poată verifica ce a ales („fără
            // ceapă", extra sos) înainte să trimită comanda.
            const customizations = [
              ...item.selected_modifiers.map((m) => `${m.group_name}: ${m.option_name}`),
              ...(item.selected_extras ?? []).map((e) => `+ ${e.name}`),
            ]
            return (
              <div
                key={item._key}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 12,
                  borderBottom: `1px solid ${PUB.border}`,
                  padding: '12px 0',
                }}
              >
                {prod?.image_url ? (
                  <img
                    src={thumbUrlFor(prod.image_url) ?? prod.image_url}
                    onError={(e) => {
                      // Imagine veche fără thumb → o singură trecere pe original.
                      if (prod.image_url && e.currentTarget.src !== prod.image_url) {
                        e.currentTarget.src = prod.image_url
                      }
                    }}
                    alt={item.product_name_snapshot}
                    loading="lazy"
                    decoding="async"
                    style={{
                      width: 52,
                      height: 52,
                      borderRadius: 12,
                      objectFit: 'cover',
                      flexShrink: 0,
                      background: PUB.surface,
                    }}
                  />
                ) : (
                  // Fără poză → monogramă (inițiala) pe gradientul temei (ca în ProductCard).
                  <div
                    aria-hidden
                    style={{
                      width: 52,
                      height: 52,
                      borderRadius: 12,
                      flexShrink: 0,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      background: accentGradient,
                    }}
                  >
                    <Monogram name={item.product_name_snapshot} size={22} color={PUB.text} />
                  </div>
                )}

                <div style={{ flex: 1, minWidth: 0 }}>
                  <div
                    style={{
                      fontFamily: 'Fraunces, Georgia, serif',
                      color: PUB.text,
                      fontSize: 16,
                      fontWeight: 600,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {item.product_name_snapshot}
                  </div>
                  {lineIssue && (
                    <div style={{ color: errorInk, fontSize: 12, fontWeight: 700 }}>
                      {T(
                        lang,
                        lineIssue === 'sold_out'
                          ? 'sold_out'
                          : lineIssue === 'unavailable'
                            ? 'cart_line_unavailable'
                            : 'cart_line_options_changed',
                      )}
                    </div>
                  )}
                  {customizations.length > 0 && (
                    <div style={{ color: PUB.text3, fontSize: 12, lineHeight: 1.45 }}>
                      {customizations.join(' · ')}
                    </div>
                  )}
                  {item.notes && (
                    <div
                      style={{
                        color: PUB.text3,
                        fontSize: 12,
                        fontStyle: 'italic',
                        lineHeight: 1.45,
                      }}
                    >
                      „{item.notes}"
                    </div>
                  )}
                  <CartLineAllergens
                    allergens={prod?.allergens}
                    avoid={allergenFilter.avoid}
                    lang={lang}
                    PUB={PUB}
                  />
                  <div style={{ color: PUB.text2, fontSize: 13, fontStyle: 'italic' }}>
                    {fmtPrice(onLineTotal(item), currency, lang)}
                  </div>
                  {/* Lotul C8d: opțiunile/extra-urile/mențiunea se schimbă pe loc,
                      fără „✕” + reluarea produsului din meniu. Linia epuizată sau
                      scoasă din meniu nu are ce redeschide; cea cu opțiuni
                      schimbate DA — editarea e chiar reparația ei. */}
                  {onEditLine && editableLineProduct(item, productById, menuLoaded) && (
                    <button
                      type="button"
                      onClick={() => {
                        handleClose()
                        onEditLine(item)
                      }}
                      aria-label={Tf(lang, 'cart_edit_named', { name: item.product_name_snapshot })}
                      className="pressable"
                      style={{
                        background: 'none',
                        border: 'none',
                        padding: '6px 0',
                        minHeight: 32,
                        color: accentInk,
                        fontFamily: 'DM Sans, sans-serif',
                        fontSize: 13,
                        fontWeight: 700,
                        textDecoration: 'underline',
                        textUnderlineOffset: 3,
                        cursor: 'pointer',
                      }}
                    >
                      {T(lang, 'cart_edit_line')}
                    </button>
                  )}
                </div>

                {/* Stepper pill */}
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 4,
                    background: PUB.surface,
                    border: `1px solid ${PUB.border}`,
                    borderRadius: 999,
                    // Padding vertical redus ca țintele de 44px să nu umfle pilula.
                    padding: '0 4px',
                  }}
                >
                  <button
                    type="button"
                    onClick={() => onUpdateQty(item._key, -1)}
                    aria-label={T(lang, 'qty_dec')}
                    className="pressable"
                    style={{
                      background: 'transparent',
                      border: 'none',
                      color: PUB.text,
                      borderRadius: '50%',
                      // Țintă de atingere 44x44 (a11y); glyph-ul rămâne mic vizual.
                      width: 44,
                      height: 44,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      fontSize: 18,
                      cursor: 'pointer',
                    }}
                  >
                    −
                  </button>
                  <span
                    style={{
                      color: PUB.text,
                      minWidth: 20,
                      textAlign: 'center',
                      fontWeight: 600,
                      fontSize: 14,
                    }}
                  >
                    {item.quantity}
                  </span>
                  <button
                    type="button"
                    onClick={() => onUpdateQty(item._key, 1)}
                    aria-label={T(lang, 'qty_inc')}
                    disabled={plusBlocked}
                    className={plusBlocked ? undefined : 'pressable'}
                    style={{
                      background: 'transparent',
                      border: 'none',
                      opacity: plusBlocked ? 0.35 : 1,
                      color: PUB.text,
                      borderRadius: '50%',
                      // Țintă de atingere 44x44 (a11y); glyph-ul rămâne mic vizual.
                      width: 44,
                      height: 44,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      fontSize: 18,
                      cursor: 'pointer',
                    }}
                  >
                    +
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => onRemove(item._key)}
                  aria-label={Tf(lang, 'remove_named', { name: item.product_name_snapshot })}
                  className="pressable"
                  style={{
                    background: 'none',
                    border: 'none',
                    color: PUB.text3,
                    fontSize: 18,
                    cursor: 'pointer',
                    lineHeight: 1,
                    flexShrink: 0,
                    // Țintă de atingere ~40px + distanță de „+" ca să nu se atingă.
                    width: 40,
                    height: 40,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    marginLeft: 6,
                  }}
                >
                  ✕
                </button>
              </div>
            )
          })}
        </div>

        {/* Notă pentru bucătărie */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={sectionLabelStyle(PUB.text2)}>{T(lang, 'qc_kitchen_note')}</div>
          <textarea
            placeholder={T(lang, 'qc_kitchen_note_ph')}
            value={localNotes}
            onChange={(e) => setLocalNotes(e.target.value)}
            onBlur={() => onNotesChange(localNotes)}
            maxLength={MAX_ORDER_NOTE}
            rows={2}
            style={{
              background: PUB.surface,
              border: `1px solid ${PUB.border}`,
              borderRadius: 14,
              color: PUB.text,
              fontFamily: 'DM Sans, sans-serif',
              // 16px: sub 16px Safari pe iOS mărește pagina la focus.
              fontSize: 16,
              padding: '12px 14px',
              resize: 'none',
              width: '100%',
            }}
          />
        </div>

        {/* Recomandate alături — carusel orizontal */}
        {suggestions.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {/* Eticheta de secțiune (eyebrow) + mesajul de upsell lizibil:
                mesajul e nudge de conversie → contrast/dimensiune de body,
                nu stilul mic-tracked de etichetă. */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <div style={sectionLabelStyle(PUB.text2)}>{T(lang, 'qc_suggested')}</div>
              <div
                style={{
                  fontFamily: 'DM Sans, sans-serif',
                  fontSize: 13,
                  fontWeight: 600,
                  color: PUB.text2,
                }}
              >
                {suggestionMsg}
              </div>
            </div>
            <div
              style={{
                display: 'flex',
                gap: 12,
                overflowX: 'auto',
                WebkitOverflowScrolling: 'touch',
                paddingBottom: 4,
                margin: '0 -20px',
                paddingInline: 20,
              }}
            >
              {suggestions.map((s) => (
                <AllergenMark
                  key={s.id}
                  conflicts={allergenConflicts(s.allergens, allergenFilter.avoid)}
                  unconfirmed={allergensUnconfirmed(s.allergens, allergenFilter.avoid)}
                  lang={lang}
                  PUB={PUB}
                  radius={16}
                  style={{ width: 150, flexShrink: 0 }}
                >
                <div
                  data-testid="checkout-suggestion"
                  data-product-id={s.id}
                  style={{
                    width: 150,
                    flexShrink: 0,
                    background: PUB.surface,
                    border: `1px solid ${PUB.border}`,
                    borderRadius: 16,
                    overflow: 'hidden',
                    display: 'flex',
                    flexDirection: 'column',
                  }}
                >
                  {s.image_url ? (
                    <img
                      src={thumbUrlFor(s.image_url) ?? s.image_url}
                      onError={(e) => {
                        if (s.image_url && e.currentTarget.src !== s.image_url) {
                          e.currentTarget.src = s.image_url
                        }
                      }}
                      alt={s.name}
                      loading="lazy"
                      decoding="async"
                      style={{ width: '100%', height: 96, objectFit: 'cover' }}
                    />
                  ) : (
                    <div
                      aria-hidden
                      style={{
                        width: '100%',
                        height: 96,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        background: accentGradient,
                      }}
                    >
                      <Monogram name={s.name} size={34} color={PUB.text} />
                    </div>
                  )}
                  <div
                    style={{
                      padding: '10px 12px',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6,
                      flex: 1,
                    }}
                  >
                    <div
                      style={{
                        fontFamily: 'Fraunces, Georgia, serif',
                        fontSize: 14,
                        fontWeight: 600,
                        color: PUB.text,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {s.name}
                    </div>
                    {/* „+” adaugă fără foaia produsului: alergenii stau aici. */}
                    <AllergenNames
                      allergens={s.allergens}
                      lang={lang}
                      color={legibleOn(PUB.text2, PUB.surface)}
                      fontFamily="DM Sans, sans-serif"
                    />
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        marginTop: 'auto',
                      }}
                    >
                      <span
                        style={{
                          fontFamily: 'Fraunces, Georgia, serif',
                          fontSize: 14,
                          fontWeight: 600,
                          color: accentInkOnSurface,
                        }}
                      >
                        {fmtPrice(s.price, currency, lang)}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleAddSuggestion(s)}
                        aria-label={Tf(lang, 'add_named', { name: s.name })}
                        className="pressable"
                        style={{
                          // Quick-add standardizat la 44x44 (a11y), ca peste tot.
                          width: 44,
                          height: 44,
                          borderRadius: '50%',
                          background: accent,
                          color: onAccent,
                          border: 'none',
                          cursor: 'pointer',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          fontSize: 18,
                          lineHeight: 1,
                          paddingBottom: 2,
                          flexShrink: 0,
                        }}
                      >
                        +
                      </button>
                    </div>
                  </div>
                </div>
                </AllergenMark>
              ))}
            </div>
          </div>
        )}

        {/* Total */}
        <div
          style={{
            display: 'flex',
            alignItems: 'baseline',
            justifyContent: 'space-between',
            borderTop: `1px solid ${PUB.border}`,
            paddingTop: 14,
          }}
        >
          <span
            style={{
              fontFamily: 'Fraunces, Georgia, serif',
              fontSize: 18,
              fontWeight: 600,
              color: PUB.text,
            }}
          >
            {T(lang, 'total')}
          </span>
          <span
            style={{
              fontFamily: 'Fraunces, Georgia, serif',
              fontSize: 26,
              fontWeight: 600,
              color: PUB.text,
            }}
          >
            {fmtPrice(cartTotal, currency, lang)}
          </span>
        </div>
        <div style={{ fontSize: 11, color: PUB.text3, textAlign: 'right', marginTop: -8 }}>
          {T(lang, 'qc_total_note')}
        </div>
        {cartHasHappyHour && (
          <div
            data-testid="qc-hh-note"
            style={{ fontSize: 12, color: PUB.text2, textAlign: 'right', marginTop: -10, lineHeight: 1.45 }}
          >
            {T(lang, 'hh_auto_note')}
          </div>
        )}

        {cartIssueNoticeKey(issueCounts) && (
          <div role="status" style={{ color: errorInk, fontSize: 13, lineHeight: 1.5, textAlign: 'center' }}>
            {T(lang, cartIssueNoticeKey(issueCounts) ?? 'cart_sold_out_notice')}
          </div>
        )}

        {submitError != null && (
          <div
            role="alert"
            style={{
              background: PUB.surface,
              border: `1px solid ${errorInk}`,
              borderRadius: 12,
              padding: '12px 14px',
              textAlign: 'center',
            }}
          >
            <div style={{ color: errorInk, fontSize: 13, lineHeight: 1.5, marginBottom: 8 }}>
              {submitError}
            </div>
            <button
              type="button"
              disabled={!canSubmit}
              onClick={submitIfAllowed}
              className={canSubmit ? 'pressable' : ''}
              style={{
                background: 'transparent',
                border: `1px solid ${errorInk}`,
                borderRadius: 8,
                color: errorInk,
                padding: '6px 16px',
                fontSize: 13,
                fontWeight: 600,
                cursor: canSubmit ? 'pointer' : 'not-allowed',
                opacity: canSubmit ? 1 : 0.5,
                fontFamily: 'inherit',
              }}
            >
              {T(lang, 'retry')}
            </button>
          </div>
        )}

        {/* CTA primar — prețul în buton (stil mockup) */}
        <button
          type="button"
          disabled={!canSubmit}
          onClick={submitIfAllowed}
          className={canSubmit ? 'pressable' : ''}
          style={{
            // Coș gol / trimitere în curs → stare dezactivată clară (surface +
            // text estompat), nu accent viu la opacitate 1.
            background: canSubmit ? accent : PUB.surface,
            color: canSubmit ? onAccent : PUB.text3,
            border: 'none',
            borderRadius: 16,
            padding: '16px 0',
            fontFamily: 'DM Sans, sans-serif',
            fontSize: 16,
            fontWeight: 700,
            cursor: canSubmit ? 'pointer' : 'not-allowed',
            opacity: submitting ? 0.7 : 1,
            boxShadow: canSubmit ? '0 6px 18px rgba(26,18,8,0.18)' : 'none',
          }}
        >
          {submitting
            ? T(lang, 'sending')
            : `${hasSent ? T(lang, 'qc_send_rest') : T(lang, 'qc_send_order')} · ${fmtPrice(cartTotal, currency, lang)}`}
        </button>

        {/* CTA secundar — Plătește masa (cere nota; doar când există comenzi trimise) */}
        {onPayTable && (
          <button
            type="button"
            onClick={onPayTable}
            disabled={payDisabled}
            className={payDisabled ? '' : 'pressable'}
            style={{
              background: 'transparent',
              color: PUB.text,
              border: `1px solid ${PUB.borderStrong}`,
              borderRadius: 16,
              padding: '14px 0',
              fontFamily: 'DM Sans, sans-serif',
              fontSize: 15,
              fontWeight: 600,
              cursor: payDisabled ? 'default' : 'pointer',
              opacity: payDisabled ? 0.6 : 1,
            }}
          >
            {payLabel ?? T(lang, 'pay_table')}
            {typeof tableTotal === 'number' ? ` · ${fmtPrice(tableTotal, currency, lang)}` : ''}
          </button>
        )}

        {/* Split pe itemi — plătește doar partea ta (mig 229) */}
        {onPaySplit && !payDisabled && (
          <button
            type="button"
            onClick={onPaySplit}
            className="pressable"
            style={{
              background: 'transparent',
              color: PUB.text2,
              border: 'none',
              padding: '10px 0',
              fontFamily: 'DM Sans, sans-serif',
              fontSize: 13,
              fontWeight: 600,
              cursor: 'pointer',
              textDecoration: 'underline',
              textUnderlineOffset: 3,
              minHeight: 44,
            }}
          >
            {T(lang, 'qc_split')}
          </button>
        )}
      </div>
    </div>
  )
}

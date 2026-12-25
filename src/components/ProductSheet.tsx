// ─────────────────────────────────────────────────────────────
// ProductSheet — Product detail modal (redesigned for telefon-first)
//
// Design principles:
//   • Spațiu generos, nu îngustat
//   • Decizia ușoară (modifiers vizibili, butonul mare)
//   • Detalii (alergeni, dietetic) colapsabile — secundar
//   • Sticky bottom CTA cu prețul actualizat live
// ─────────────────────────────────────────────────────────────
import { useEffect, useRef, useState } from 'react'
import { FocusTrap } from './ui/FocusTrap'
import { useBodyScrollLock } from '../hooks/useBodyScrollLock'
import type { ModifierGroup, Product } from '../lib/qr'
import { modifierGroupMin } from '../lib/qr'
import type { CartItem } from '../lib/orders'
import { MAX_ITEM_NOTE, MAX_LINE_QTY } from '../lib/orders'
import { fmtPrice, fmtPriceDelta, type MenuCurrency } from '../lib/currency'
import {
  buildSelectedModifiers,
  groupMax,
  initialSelections,
  isMultiSelection,
  missingGroups,
  productOptionsUnavailable,
  pruneSelections,
  selectedCount as countSelected,
  selectionDelta,
  selectionsComplete,
  toggleOption,
  type OptionSelections,
} from '../lib/optionSelection'
import { ALLERGENS, DIETARY_TAGS } from '../lib/constants'
import { allergenEntries } from '../lib/allergens'
import { legibleOn, readableTextOn, type MenuTheme } from '../lib/themes'
import Icon, { type IconName } from './ui/Icon'
import { T } from '../lib/publicMenuStrings'
import { dietaryLabel, modifierGroupHintT, Tf } from '../lib/guestI18n'

// Regulile de selecție (min/max, ce se numără, deselectarea pe un grup
// opțional single) vin din motorul comun, ca la ospătar (lotul O4b).
type Selections = OptionSelections
const isSet = isMultiSelection

/**
 * Ce face fișa (ux-guest-2):
 *   'order' — comandă (QR cu comenzi, ridicare pe /m): cantitate, mențiuni, „Adaugă în coș";
 *   'list'  — „Lista mea" (/m fără ridicare): lista e LOCALĂ, nu se trimite nicăieri,
 *             deci fără mențiuni pentru bucătărie și cu „Adaugă în listă";
 *   'view'  — doar citire (QR pe Planul 1 sau cu comenzile oprite): descrierea,
 *             valorile nutriționale și ALERGENII, fără niciun buton care ar
 *             promite o comandă imposibilă. Înainte, pe acest caz fișa nu se
 *             deschidea deloc, iar alergenii nu se vedeau nicăieri.
 */
export type ProductSheetMode = 'order' | 'list' | 'view'

interface ProductSheetProps {
  product: Product
  accent: string
  theme: MenuTheme
  onAdd: (item: CartItem) => void
  onClose: () => void
  /** Moneda meniului (mig 205/206) — default 'RON'. */
  currency?: MenuCurrency
  /** Reducere Happy Hour activă pe produs (%) — DOAR afișare, ca pe ProductCard.
      Reducerea reală se aplică server-side la trimitere (trigger mig 077). */
  happyHourPct?: number
  /** Limba aleasă de oaspete în meniu — default 'ro'. */
  lang?: string
  /** Vezi ProductSheetMode — default 'order' (comportamentul istoric). */
  mode?: ProductSheetMode
  /** Lotul C8d: linia din coș redeschisă pentru editare. Fișa pornește cu
   *  opțiunile, extra-urile, cantitatea și mențiunea ei, CTA-ul devine
   *  „Actualizează”, iar `onAdd` primește linia cu ACEEAȘI `_key` (apelantul
   *  o înlocuiește pe loc prin `replaceCartLine`, nu adaugă una nouă). */
  editLine?: CartItem
}

function ProductSheet({
  product,
  accent,
  theme,
  onAdd,
  onClose,
  currency = 'RON',
  happyHourPct = 0,
  lang = 'ro',
  mode = 'order',
  editLine,
}: ProductSheetProps) {
  const isView = mode === 'view'
  const PUB = {
    bg: theme.colors.bg,
    surface: theme.colors.surface,
    text: theme.colors.text,
    text2: theme.colors.text2,
    textMuted: theme.colors.text3,
    border: theme.colors.border,
    borderStrong: theme.colors.borderStrong,
  }
  const accentGradient = theme.colors.accentGradient
  useBodyScrollLock(true)
  // Pe editare (lotul C8d) starea pornește din linie; opțiunile/extra-urile
  // care nu mai există sau nu mai sunt disponibile cad (seed + prune de mai jos).
  const [selections, setSelections] = useState<Selections>(() =>
    editLine ? initialSelections(product.modifier_groups, editLine.selected_modifiers) : {},
  )
  const [qty, setQty] = useState<number>(() =>
    editLine ? Math.min(MAX_LINE_QTY, Math.max(1, editLine.quantity)) : 1,
  )
  const [notes, setNotes] = useState<string>(() => (mode === 'order' ? (editLine?.notes ?? '') : ''))
  const [selectedExtras, setSelectedExtras] = useState<Set<string>>(
    () => new Set((editLine?.selected_extras ?? []).map((e) => e.id)),
  )
  // Pe 'view' alergenii sunt chiar motivul pentru care oaspetele a deschis
  // fișa — îi arătăm din prima, fără un tap în plus.
  const [moreInfoOpen, setMoreInfoOpen] = useState(isView)
  const closeBtnRef = useRef<HTMLButtonElement>(null)

  // Semantică de dialog modal: focus pe butonul de închidere la deschidere +
  // Escape → onClose (screen reader-ul anunță dialogul, tastatura nu rămâne
  // blocată pe lista de produse din spate).
  useEffect(() => {
    closeBtnRef.current?.focus()
    function onKeyDown(e: KeyboardEvent): void {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const groups = product.modifier_groups

  // Doar opțiunile care EXISTĂ și sunt disponibile se numără: după o
  // reîmprospătare a meniului cu fișa deschisă, un id dispărut nu mai poate
  // „satisface” un grup obligatoriu (OPT-10).
  function selectedCount(g: ModifierGroup): number {
    return countSelected(g, selections)
  }

  // Alegerile rămase fără opțiune (meniul s-a schimbat) se curăță, ca prețul
  // și butonul să spună adevărul. La fel extra-urile scoase.
  useEffect(() => {
    setSelections((prev) => pruneSelections(product.modifier_groups, prev))
    setSelectedExtras((prev) => {
      const valid = new Set((product.extras ?? []).filter((e) => e.is_available !== false).map((e) => e.id))
      const kept = [...prev].filter((id) => valid.has(id))
      return kept.length === prev.size ? prev : new Set(kept)
    })
  }, [product.modifier_groups, product.extras])

  // min_select/max_select respectate real (paritate cu serverul, mig 191).
  // mig 313: un produs epuizat (din stoc sau de personal) nu se adaugă, chiar
  // dacă foaia era deja deschisă când meniul s-a reîmprospătat. Lotul O4b: nici
  // unul al cărui grup obligatoriu nu mai are opțiuni disponibile (OPT-4).
  const soldOut = product.is_sold_out === true
  const optionsBlocked = productOptionsUnavailable(product)
  const canAdd = !soldOut && !optionsBlocked && selectionsComplete(groups, selections)
  const firstMissing = missingGroups(groups, selections)[0] ?? null

  function modDelta(): number {
    return selectionDelta(groups, selections)
  }

  function buildModifiers() {
    return buildSelectedModifiers(groups, selections)
  }

  // Single: alege; a doua atingere deselectează DOAR pe un grup opțional
  // (OPT-6). Multiple: bifează/debifează, fără să treacă de maxim.
  function toggle(g: ModifierGroup, oid: string): void {
    setSelections((prev) => toggleOption(g, prev, oid))
  }

  function extrasDelta(): number {
    return (product.extras ?? [])
      .filter((e) => selectedExtras.has(e.id))
      .reduce((s, e) => s + Number(e.price), 0)
  }

  function toggleExtra(id: string): void {
    setSelectedExtras((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const unitTotal = product.price + modDelta() + extrasDelta()
  const totalPrice = unitTotal * qty

  // Maroul „Alergeni”, lizibil și pe tema închisă (fix, avea 3,5:1).
  const allergenInk = legibleOn('#8B6914', PUB.surface)

  // Top compact badges (priority: special > diet > prep time > portion > allergens)
  // icon: null → nu există un icon vectorial potrivit (ex. porție), rămâne text simplu.
  // Culorile trec prin `legibleOn` la randare: „Vegetarian” avea 2,6:1.
  const topBadges: { icon: IconName | null; label: string; color: string }[] = []
  if (product.is_daily_special) topBadges.push({ icon: 'star', label: T(lang, 'ps_special'), color: accent })
  if (product.dietary_tags?.includes('vegan'))
    topBadges.push({ icon: 'leaf', label: T(lang, 'diet_vegan'), color: '#388E3C' })
  else if (product.dietary_tags?.includes('vegetarian'))
    topBadges.push({ icon: 'leaf', label: T(lang, 'diet_vegetarian'), color: '#4CAF6E' })
  // Prep time: doar dacă e setat
  if (product.prep_time_minutes && product.prep_time_minutes > 0) {
    topBadges.push({ icon: 'clock', label: `~${product.prep_time_minutes} min`, color: '#5A8DBA' })
  }
  // Porție: text liber dacă e setat
  if (product.portion_size && product.portion_size.length > 0) {
    topBadges.push({ icon: null, label: product.portion_size, color: '#7A6A52' })
  }
  if (product.allergens && product.allergens.length > 0) {
    topBadges.push({ icon: 'alert', label: T(lang, 'allergens_title'), color: allergenInk })
  }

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
        zIndex: 200,
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={product.name}
        style={{
          background: PUB.bg,
          borderRadius: '20px 20px 0 0',
          width: '100%',
          maxWidth: 480,
          maxHeight: '92vh',
          display: 'flex',
          flexDirection: 'column',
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
            margin: '10px auto 0',
            flexShrink: 0,
          }}
        />

        {/* Buton de închidere — X clar (cerere UX: înapoi la meniu).
            Backdrop-ul + drag handle rămân; ăsta e afordanța vizibilă. */}
        <button
          type="button"
          ref={closeBtnRef}
          onClick={onClose}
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

        {/* Scrollable content */}
        <div style={{ flex: 1, overflowY: 'auto', WebkitOverflowScrolling: 'touch' }}>
          {/* Hero image / fallback cu pictogramă — 16:9 */}
          {product.image_url ? (
            <div style={{ position: 'relative', marginTop: 12 }}>
              <img
                src={product.image_url}
                alt={product.name}
                loading="lazy"
                decoding="async"
                style={{
                  width: '100%',
                  aspectRatio: '16/9',
                  objectFit: 'cover',
                  display: 'block',
                  background: PUB.surface,
                }}
              />
              {/* Disclaimer transparență: imagine generată de AI = ilustrativă. */}
              {(product.ai_generated_fields ?? []).includes('image_url') && (
                <span
                  style={{
                    position: 'absolute',
                    bottom: 8,
                    right: 8,
                    fontSize: 10,
                    fontWeight: 600,
                    color: '#fff',
                    background: 'rgba(0,0,0,0.55)',
                    backdropFilter: 'blur(4px)',
                    padding: '3px 8px',
                    borderRadius: 100,
                    fontFamily: 'DM Sans, sans-serif',
                  }}
                >
                  {T(lang, 'illustrative_image')}
                </span>
              )}
            </div>
          ) : (
            <div
              style={{
                width: '100%',
                aspectRatio: '16/9',
                marginTop: 12,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                background: accentGradient,
              }}
            >
              <Icon name="utensils" size={56} color="rgba(255,255,255,0.6)" strokeWidth={1.3} />
            </div>
          )}

          <div
            style={{ padding: '20px 22px 24px', display: 'flex', flexDirection: 'column', gap: 18 }}
          >
            {/* Identity block: name + price */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <h2
                style={{
                  margin: 0,
                  fontFamily: 'Fraunces, Georgia, serif',
                  fontSize: 24,
                  fontWeight: 600,
                  color: PUB.text,
                  lineHeight: 1.2,
                  letterSpacing: '-0.015em',
                }}
              >
                {product.name}
              </h2>

              {/* Happy Hour: paritate de afișare cu ProductCard (preț tăiat +
                  redus + „-N%"). Reducerea REALĂ se aplică server-side la
                  trimiterea comenzii — aici doar informăm consistent. */}
              {happyHourPct > 0 ? (
                <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' }}>
                  <span
                    style={{
                      fontFamily: 'Fraunces, Georgia, serif',
                      fontSize: 16,
                      color: PUB.textMuted,
                      textDecoration: 'line-through',
                    }}
                  >
                    {fmtPrice(product.price, currency, lang)}
                  </span>
                  <span
                    style={{
                      fontFamily: 'Fraunces, Georgia, serif',
                      fontSize: 22,
                      fontWeight: 700,
                      color: '#4CAF6E',
                      letterSpacing: '-0.01em',
                    }}
                  >
                    {fmtPrice(product.price * (1 - happyHourPct / 100), currency, lang)}
                  </span>
                  <span
                    style={{
                      fontSize: 12,
                      fontWeight: 700,
                      color: '#4CAF6E',
                      background: 'rgba(76,175,110,0.12)',
                      borderRadius: 6,
                      padding: '2px 7px',
                      fontFamily: 'DM Sans, sans-serif',
                    }}
                  >
                    -{Math.round(happyHourPct)}% Happy Hour
                  </span>
                </div>
              ) : (
                <div
                  style={{
                    fontFamily: 'Fraunces, Georgia, serif',
                    fontSize: 22,
                    fontWeight: 700,
                    color: accent,
                    letterSpacing: '-0.01em',
                  }}
                >
                  {fmtPrice(product.price, currency, lang)}
                </div>
              )}
              {/* „Se aplică automat la trimiterea comenzii" e adevărat DOAR pe
                  'order' — pe „Lista mea" și pe meniul fără comenzi nu se
                  trimite nimic, deci nota ar promite o reducere aplicată. */}
              {happyHourPct > 0 && mode === 'order' && (
                <div
                  style={{
                    fontSize: 12,
                    color: PUB.textMuted,
                    fontFamily: 'DM Sans, sans-serif',
                  }}
                >
                  {T(lang, 'hh_auto_note')}
                </div>
              )}
            </div>

            {/* Description */}
            {product.description && product.description.length > 0 && (
              <p
                style={{
                  margin: 0,
                  fontSize: 15,
                  color: PUB.text2,
                  lineHeight: 1.55,
                  fontFamily: 'DM Sans, sans-serif',
                }}
              >
                {product.description}
              </p>
            )}

            {/* Valori nutriționale (estimative) — afișate doar dacă există */}
            {(product.calories != null ||
              product.protein_g != null ||
              product.carbs_g != null ||
              product.fat_g != null) && (
              <div
                style={{
                  background: PUB.surface,
                  border: `1px solid ${PUB.border}`,
                  borderRadius: 12,
                  padding: '11px 14px',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    gap: 16,
                    flexWrap: 'wrap',
                    fontFamily: 'DM Sans, sans-serif',
                  }}
                >
                  {([
                    [T(lang, 'nut_calories'), product.calories, 'kcal'],
                    [T(lang, 'nut_protein'), product.protein_g, 'g'],
                    [T(lang, 'nut_carbs'), product.carbs_g, 'g'],
                    [T(lang, 'nut_fat'), product.fat_g, 'g'],
                  ] as Array<[string, number | null, string]>)
                    .filter(([, v]) => v != null)
                    .map(([label, v, unit]) => (
                      <div key={label}>
                        <div style={{ fontSize: 15, fontWeight: 700, color: PUB.text }}>
                          {v}
                          <span style={{ fontSize: 11, fontWeight: 400, color: PUB.text2, marginLeft: 2 }}>
                            {unit}
                          </span>
                        </div>
                        <div style={{ fontSize: 11, color: PUB.text2 }}>{label}</div>
                      </div>
                    ))}
                </div>
                <div style={{ fontSize: 10.5, color: PUB.text2, marginTop: 8, opacity: 0.8 }}>
                  {T(lang, 'nut_estimate')}
                </div>
              </div>
            )}

            {/* Quick info card — chips for at-a-glance info */}
            {topBadges.length > 0 && (
              <div
                style={{
                  background: PUB.surface,
                  border: `1px solid ${PUB.border}`,
                  borderRadius: 12,
                  padding: '11px 14px',
                  display: 'flex',
                  flexWrap: 'wrap',
                  gap: 8,
                }}
              >
                {topBadges.map((b) => {
                  const ink = legibleOn(b.color, PUB.surface)
                  return (
                    <span
                      key={b.label}
                      style={{
                        fontSize: 12,
                        fontWeight: 600,
                        color: ink,
                        fontFamily: 'DM Sans, sans-serif',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 4,
                      }}
                    >
                      {b.icon && <Icon name={b.icon} size={13} color={ink} />}
                      <span>{b.label}</span>
                    </span>
                  )
                })}
              </div>
            )}

            {/* Doar citire: opțiunile și extra-urile ca listă informativă (cu
                prețul în plus), fără butoane care ar părea că se pot alege. */}
            {isView &&
              [
                ...groups.map((g) => ({
                  id: g.id,
                  title: g.name,
                  items: g.modifier_options.map((o) => ({
                    id: o.id,
                    label: o.name,
                    delta: o.price_delta,
                  })),
                })),
                ...((product.extras ?? []).length > 0
                  ? [
                      {
                        id: 'extras',
                        title: T(lang, 'add_extras'),
                        items: product.extras.map((e) => ({
                          id: e.id,
                          label: e.name,
                          delta: Number(e.price),
                        })),
                      },
                    ]
                  : []),
              ]
                .filter((sec) => sec.items.length > 0)
                .map((sec) => (
                  <div key={sec.id} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <div
                      style={{
                        fontSize: 14,
                        fontWeight: 700,
                        color: PUB.text,
                        fontFamily: 'DM Sans, sans-serif',
                        letterSpacing: '0.01em',
                      }}
                    >
                      {sec.title}
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                      {sec.items.map((it) => (
                        <span
                          key={it.id}
                          style={{
                            fontSize: 13,
                            padding: '6px 11px',
                            borderRadius: 100,
                            background: PUB.surface,
                            border: `1px solid ${PUB.border}`,
                            color: PUB.text2,
                            fontFamily: 'DM Sans, sans-serif',
                          }}
                        >
                          {it.label}
                          {it.delta !== 0 && ` ${fmtPriceDelta(it.delta, currency, lang)}`}
                        </span>
                      ))}
                    </div>
                  </div>
                ))}

            {/* Modifier groups — clear required/optional labeling (nu pe 'view') */}
            {(isView ? [] : groups).map((g) => {
              const sel = selections[g.id]
              const groupMin = modifierGroupMin(g)
              const groupCount = selectedCount(g)
              const groupMet = groupCount >= groupMin
              const groupHint = modifierGroupHintT(lang, g, groupMin)
              // Plafon atins pe grup multiplu → opțiunile nebifate se dezactivează.
              const max = groupMax(g)
              const atMax = g.selection_type === 'multiple' && max != null && groupCount >= max

              return (
                <div key={g.id} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                    }}
                  >
                    <div
                      style={{
                        fontSize: 14,
                        fontWeight: 700,
                        color: PUB.text,
                        fontFamily: 'DM Sans, sans-serif',
                        letterSpacing: '0.01em',
                      }}
                    >
                      {g.name}
                    </div>
                    <div
                      style={{
                        fontSize: 11,
                        fontWeight: 600,
                        color:
                          groupMin > 0 ? (groupMet ? '#4CAF6E' : '#c0392b') : PUB.textMuted,
                        fontFamily: 'DM Sans, sans-serif',
                        textTransform: 'uppercase',
                        letterSpacing: '0.05em',
                        display: 'flex',
                        alignItems: 'center',
                        gap: 4,
                      }}
                    >
                      {groupMin > 0 && groupMet && <Icon name="check" size={11} color="#4CAF6E" />}
                      {groupMin > 0
                        ? groupMet
                          ? T(lang, 'mod_selected')
                          : T(lang, 'mod_required')
                        : T(lang, 'mod_optional')}
                    </div>
                  </div>

                  {/* Microcopy min/max sub titlul grupului („Alege între…" etc.). */}
                  {groupHint && (
                    <div
                      style={{
                        fontSize: 12,
                        color: PUB.textMuted,
                        fontFamily: 'DM Sans, sans-serif',
                        marginTop: -4,
                      }}
                    >
                      {groupHint}
                    </div>
                  )}

                  <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                    {g.modifier_options.map((opt) => {
                      const isSel =
                        g.selection_type === 'single'
                          ? !isSet(sel) && sel === opt.id
                          : isSet(sel) && sel.has(opt.id)
                      // La plafon, opțiunile nebifate se blochează (hint vizual
                      // „Maxim N" e afișat sub titlul grupului).
                      const isDisabled = atMax && !isSel

                      return (
                        <button
                          key={opt.id}
                          disabled={isDisabled}
                          role={g.selection_type === 'single' ? 'radio' : undefined}
                          aria-checked={g.selection_type === 'single' ? isSel : undefined}
                          aria-pressed={g.selection_type === 'single' ? undefined : isSel}
                          onClick={() => toggle(g, opt.id)}
                          style={{
                            background: isSel ? `${accent}14` : PUB.surface,
                            border: `1.5px solid ${isSel ? accent : PUB.border}`,
                            borderRadius: 10,
                            padding: '13px 16px',
                            color: PUB.text,
                            fontFamily: 'DM Sans, sans-serif',
                            fontSize: 14,
                            fontWeight: isSel ? 600 : 500,
                            cursor: isDisabled ? 'not-allowed' : 'pointer',
                            opacity: isDisabled ? 0.45 : 1,
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 12,
                            textAlign: 'left',
                            minHeight: 44,
                            transition: 'border-color 0.15s, background 0.15s',
                          }}
                        >
                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 10,
                              flex: 1,
                              minWidth: 0,
                            }}
                          >
                            {/* Visual indicator — radio or checkbox style */}
                            <span
                              style={{
                                width: 18,
                                height: 18,
                                flexShrink: 0,
                                borderRadius: g.selection_type === 'single' ? '50%' : 4,
                                border: `2px solid ${isSel ? accent : PUB.borderStrong}`,
                                background: isSel ? accent : 'transparent',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                transition: 'all 0.15s',
                              }}
                            >
                              {isSel &&
                                (g.selection_type === 'single' ? (
                                  <span
                                    style={{
                                      width: 6,
                                      height: 6,
                                      borderRadius: '50%',
                                      background: '#fff',
                                    }}
                                  />
                                ) : (
                                  <Icon name="check" size={11} color="#fff" strokeWidth={2.6} />
                                ))}
                            </span>
                            <span
                              style={{
                                flex: 1,
                                minWidth: 0,
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                              }}
                            >
                              {opt.name}
                            </span>
                          </div>
                          {opt.price_delta !== 0 && (
                            <span
                              style={{
                                fontSize: 13,
                                fontWeight: 600,
                                color: accent,
                                fontFamily: 'Fraunces, Georgia, serif',
                                flexShrink: 0,
                              }}
                            >
                              {fmtPriceDelta(opt.price_delta, currency, lang)}
                            </span>
                          )}
                        </button>
                      )
                    })}
                  </div>
                </div>
              )
            })}

            {/* Extras (add-ons opționale plătite) */}
            {!isView && (product.extras ?? []).length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                  }}
                >
                  <div
                    style={{
                      fontSize: 14,
                      fontWeight: 700,
                      color: PUB.text,
                      fontFamily: 'DM Sans, sans-serif',
                      letterSpacing: '0.01em',
                    }}
                  >
                    {T(lang, 'add_extras')}
                  </div>
                  <div
                    style={{
                      fontSize: 11,
                      fontWeight: 600,
                      color: PUB.textMuted,
                      fontFamily: 'DM Sans, sans-serif',
                      textTransform: 'uppercase',
                      letterSpacing: '0.05em',
                    }}
                  >
                    {T(lang, 'mod_optional')}
                  </div>
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                  {product.extras.map((extra) => {
                    const isSel = selectedExtras.has(extra.id)
                    return (
                      <button
                        key={extra.id}
                        aria-pressed={isSel}
                        onClick={() => toggleExtra(extra.id)}
                        style={{
                          background: isSel ? `${accent}14` : PUB.surface,
                          border: `1.5px solid ${isSel ? accent : PUB.border}`,
                          borderRadius: 10,
                          padding: '13px 16px',
                          color: PUB.text,
                          fontFamily: 'DM Sans, sans-serif',
                          fontSize: 14,
                          fontWeight: isSel ? 600 : 500,
                          cursor: 'pointer',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 12,
                          textAlign: 'left',
                          minHeight: 44,
                          transition: 'border-color 0.15s, background 0.15s',
                        }}
                      >
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 10,
                            flex: 1,
                            minWidth: 0,
                          }}
                        >
                          <span
                            style={{
                              width: 18,
                              height: 18,
                              flexShrink: 0,
                              borderRadius: 4,
                              border: `2px solid ${isSel ? accent : PUB.borderStrong}`,
                              background: isSel ? accent : 'transparent',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              transition: 'all 0.15s',
                            }}
                          >
                            {isSel && <Icon name="check" size={11} color="#fff" strokeWidth={2.6} />}
                          </span>
                          <span
                            style={{
                              flex: 1,
                              minWidth: 0,
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                            }}
                          >
                            {extra.name}
                          </span>
                        </div>
                        <span
                          style={{
                            fontSize: 13,
                            fontWeight: 600,
                            color: accent,
                            fontFamily: 'Fraunces, Georgia, serif',
                            flexShrink: 0,
                          }}
                        >
                          +{fmtPrice(Number(extra.price), currency, lang)}
                        </span>
                      </button>
                    )
                  })}
                </div>
              </div>
            )}

            {/* Quantity stepper */}
            {!isView && (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '14px 16px',
                  background: PUB.surface,
                  border: `1px solid ${PUB.border}`,
                  borderRadius: 12,
                }}
              >
                <span
                  style={{
                    fontSize: 14,
                    fontWeight: 600,
                    color: PUB.text,
                    fontFamily: 'DM Sans, sans-serif',
                  }}
                >
                  {T(lang, 'quantity')}
                </span>
                <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
                  <button
                    onClick={() => setQty((q) => Math.max(1, q - 1))}
                    disabled={qty === 1}
                    aria-label={T(lang, 'qty_dec')}
                    style={{
                      width: 44,
                      height: 44,
                      borderRadius: '50%',
                      background: qty === 1 ? PUB.border : PUB.surface,
                      border: `1.5px solid ${qty === 1 ? PUB.border : PUB.borderStrong}`,
                      color: qty === 1 ? PUB.textMuted : PUB.text,
                      fontSize: 18,
                      lineHeight: 1,
                      paddingBottom: 2,
                      cursor: qty === 1 ? 'not-allowed' : 'pointer',
                      fontFamily: 'DM Sans, sans-serif',
                    }}
                  >
                    −
                  </button>
                  <span
                    style={{
                      fontSize: 18,
                      fontWeight: 700,
                      color: PUB.text,
                      fontFamily: 'Fraunces, Georgia, serif',
                      minWidth: 24,
                      textAlign: 'center',
                    }}
                  >
                    {qty}
                  </span>
                  <button
                    onClick={() => setQty((q) => Math.min(MAX_LINE_QTY, q + 1))}
                    aria-label={T(lang, 'qty_inc')}
                    // Serverul primește cel mult 20 pe linie (OPT-13).
                    disabled={qty >= MAX_LINE_QTY}
                    style={{
                      width: 44,
                      height: 44,
                      borderRadius: '50%',
                      background: PUB.surface,
                      border: `1.5px solid ${PUB.borderStrong}`,
                      color: PUB.text,
                      fontSize: 20,
                      lineHeight: 1,
                      paddingBottom: 2,
                      cursor: qty >= MAX_LINE_QTY ? 'not-allowed' : 'pointer',
                      opacity: qty >= MAX_LINE_QTY ? 0.4 : 1,
                      fontFamily: 'DM Sans, sans-serif',
                    }}
                  >
                    +
                  </button>
                </div>
              </div>
            )}

            {/* Mențiuni pentru bucătărie — doar pe 'order': „Lista mea" nu ajunge
                la bucătărie, iar pe 'view' nu se comandă nimic. */}
            {mode === 'order' && (
              <textarea
                placeholder={T(lang, 'special_requests_opt')}
                aria-label={T(lang, 'special_requests_opt')}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                maxLength={MAX_ITEM_NOTE}
                rows={2}
                style={{
                  background: PUB.surface,
                  border: `1px solid ${PUB.border}`,
                  borderRadius: 10,
                  color: PUB.text,
                  fontFamily: 'DM Sans, sans-serif',
                  // 16px minim: sub 16 iOS Safari face zoom la fiecare focus
                  // (ux-guest-5), iar fișa sare în față peste meniu.
                  fontSize: 16,
                  lineHeight: 1.45,
                  padding: '12px 14px',
                  resize: 'none',
                  outline: 'none',
                  width: '100%',
                  boxSizing: 'border-box',
                }}
              />
            )}

            {/* "Mai multe info" — collapsible details */}
            {(product.allergens?.length > 0 || product.dietary_tags?.length > 0) && (
              <div
                style={{
                  border: `1px solid ${PUB.border}`,
                  borderRadius: 12,
                  background: PUB.surface,
                  overflow: 'hidden',
                }}
              >
                <button
                  onClick={() => setMoreInfoOpen((v) => !v)}
                  aria-expanded={moreInfoOpen}
                  style={{
                    width: '100%',
                    background: 'transparent',
                    border: 'none',
                    padding: '13px 16px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    cursor: 'pointer',
                    fontFamily: 'DM Sans, sans-serif',
                    fontSize: 14,
                    fontWeight: 600,
                    color: PUB.text,
                  }}
                >
                  <span>{T(lang, 'more_info')}</span>
                  <span
                    style={{
                      display: 'inline-flex',
                      color: PUB.textMuted,
                      transform: moreInfoOpen ? 'rotate(180deg)' : 'rotate(0deg)',
                      transition: 'transform 0.2s',
                    }}
                  >
                    <Icon name="chevronDown" size={16} />
                  </span>
                </button>

                {moreInfoOpen && (
                  <div
                    style={{
                      padding: '0 16px 16px',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 14,
                    }}
                  >
                    {/* Dietary tags expanded */}
                    {product.dietary_tags && product.dietary_tags.length > 0 && (
                      <div>
                        <div
                          style={{
                            fontSize: 11,
                            fontWeight: 700,
                            color: PUB.textMuted,
                            textTransform: 'uppercase',
                            letterSpacing: '0.07em',
                            marginBottom: 8,
                          }}
                        >
                          {T(lang, 'diet_tags_title')}
                        </div>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                          {product.dietary_tags.map((id) => {
                            const tag = DIETARY_TAGS.find((t) => t.id === id)
                            if (!tag) return null
                            return (
                              <span
                                key={id}
                                style={{
                                  fontSize: 12,
                                  fontWeight: 600,
                                  padding: '5px 11px',
                                  borderRadius: 100,
                                  background: tag.color + '22',
                                  // Ca la alergeni: textul temei; culoarea
                                  // etichetei (~2:1) rămâne pe fundal și chenar.
                                  color: PUB.text,
                                  border: `1px solid ${tag.color}44`,
                                  fontFamily: 'DM Sans, sans-serif',
                                }}
                              >
                                {dietaryLabel(lang, tag.id, tag.label)}
                              </span>
                            )
                          })}
                        </div>
                      </div>
                    )}

                    {/* Allergens expanded */}
                    {product.allergens && product.allergens.length > 0 && (
                      <div>
                        <div
                          style={{
                            fontSize: 11,
                            fontWeight: 700,
                            color: allergenInk,
                            textTransform: 'uppercase',
                            letterSpacing: '0.07em',
                            marginBottom: 8,
                            display: 'flex',
                            alignItems: 'center',
                            gap: 4,
                          }}
                        >
                          <Icon name="alert" size={12} color={allergenInk} /> {T(lang, 'allergens_title')}
                        </div>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                          {/* Aceeași listă ca pe card (lotul C): ordine canonică, fără
                              duplicate, iar un id necunoscut NU dispare. */}
                          {allergenEntries(product.allergens, lang).map((e) => {
                            const a = ALLERGENS.find((x) => x.id === e.id)
                            return (
                              <span
                                key={e.id}
                                data-allergen={e.id}
                                // Descrierea (exemple de alimente) există doar în română.
                                title={lang === 'ro' && a ? a.desc : undefined}
                                style={{
                                  fontSize: 12,
                                  fontWeight: 500,
                                  padding: '4px 10px',
                                  borderRadius: 8,
                                  background: 'rgba(139,105,20,0.12)',
                                  // Culoarea textului temei: numele e singurul
                                  // semnal, iar maroul fix avea 2:1 pe tema închisă.
                                  color: PUB.text,
                                  border: '1px solid rgba(139,105,20,0.2)',
                                  fontFamily: 'DM Sans, sans-serif',
                                  // Un nume brut foarte lung (date vechi) se rupe,
                                  // altfel cutia (overflow hidden) i-ar tăia capătul.
                                  overflowWrap: 'anywhere',
                                }}
                              >
                                {e.label}
                              </span>
                            )
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Sticky bottom CTA — peste bara de home a iPhone-ului (ux-guest-11):
            index.html are viewport-fit=cover, deci fără safe-area butonul stătea
            sub indicator. */}
        <div
          style={{
            padding: '14px 22px calc(22px + env(safe-area-inset-bottom, 0px))',
            background: PUB.bg,
            borderTop: `1px solid ${PUB.border}`,
            flexShrink: 0,
          }}
        >
          {isView ? (
            <button
              type="button"
              onClick={onClose}
              style={{
                background: 'transparent',
                color: PUB.text,
                border: `1px solid ${PUB.borderStrong}`,
                borderRadius: 14,
                padding: '15px 20px',
                fontFamily: 'DM Sans, sans-serif',
                fontSize: 15,
                fontWeight: 700,
                cursor: 'pointer',
                width: '100%',
                minHeight: 52,
              }}
            >
              {T(lang, 'close')}
            </button>
          ) : (
            <button
              disabled={!canAdd}
              onClick={() => {
                const extrasForCart = (product.extras ?? [])
                  .filter((e) => selectedExtras.has(e.id))
                  .map((e) => ({ id: e.id, name: e.name, price: Number(e.price) }))
                onAdd({
                  _key: editLine?._key ?? crypto.randomUUID(),
                  product_id: product.id,
                  product_name_snapshot: product.name,
                  unit_price_snapshot: product.price,
                  quantity: qty,
                  selected_modifiers: buildModifiers(),
                  notes: mode === 'order' && notes.length > 0 ? notes : null,
                  selected_extras: extrasForCart.length > 0 ? extrasForCart : undefined,
                })
                onClose()
              }}
              style={{
                background: canAdd ? accent : PUB.borderStrong,
                // Textul peste accent se alege pe contrast (a11y-guest-cta-white-on-accent):
                // alb fix pica AA pe accentele deschise ale temelor.
                color: canAdd ? readableTextOn(accent, PUB.text) : PUB.textMuted,
                border: 'none',
                borderRadius: 14,
                padding: '15px 20px',
                fontFamily: 'DM Sans, sans-serif',
                fontSize: 15,
                fontWeight: 700,
                letterSpacing: '0.01em',
                cursor: canAdd ? 'pointer' : 'not-allowed',
                width: '100%',
                minHeight: 52,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 10,
                transition: 'background 0.15s',
                boxShadow: canAdd ? `0 4px 14px ${accent}59` : 'none',
              }}
            >
              <span>
                {soldOut
                  ? T(lang, 'sold_out')
                  : optionsBlocked
                    ? T(lang, 'options_unavailable_now')
                    : canAdd
                      ? editLine
                        ? T(lang, 'ps_update_line')
                        : T(lang, mode === 'list' ? 'add_to_list' : 'add_to_cart')
                      : firstMissing
                        ? Tf(lang, 'select_group_named', { group: firstMissing.name })
                        : T(lang, 'select_required')}
              </span>
              {canAdd && <span style={{ fontFamily: 'Fraunces, Georgia, serif' }}>·</span>}
              {canAdd && (
                <span style={{ fontFamily: 'Fraunces, Georgia, serif' }}>
                  {fmtPrice(totalPrice, currency, lang)}
                </span>
              )}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

export default ProductSheet

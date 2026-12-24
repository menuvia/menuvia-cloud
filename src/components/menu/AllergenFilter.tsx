import { useId, useState, type CSSProperties, type ReactNode } from 'react'
import { ALLERGENS } from '../../lib/constants'
import { allergenEntries, allergenListLabel } from '../../lib/allergens'
import {
  allergenConflicts,
  allergensUnconfirmed,
  type AllergenFilterState,
} from '../../lib/allergenFilter'
import { allergenLabel, Tf } from '../../lib/guestI18n'
import { T } from '../../lib/publicMenuStrings'
import { legibleOn, readableTextOn } from '../../lib/themes'
import { Icon } from '../ui/Icon'

// ─────────────────────────────────────────────────────────────
// Filtrul de alergeni de pe meniul oaspetelui (lotul C8d) — /q și /m.
//
//   * `AllergenFilterBar`: butonul „Alergeni de evitat (N)” care deschide un
//     panou INLINE (nu un dialog: rămâne în fluxul paginii, fără capcană de
//     focus) cu cei 14 alergeni ca butoane comutabile (`aria-pressed`),
//     comutatorul „Ascunde produsele care îi conțin”, golirea filtrului și
//     avertismentul că datele le declară localul — care rămâne pe ecran și cu
//     panoul închis cât timp filtrul e pornit (AUN2);
//   * `AllergenMark`: învelișul cardului. Fără conflict → cardul neatins; cu
//     conflict → DOAR imaginea produsului se estompează (regula
//     `[data-allergen-conflict] img` din styles/global.css), iar sub card apare
//     „Conține: Gluten, Lapte”. Textul cardului (nume, descriere, preț,
//     butoane) rămâne OPAC: o opacitate pe tot cardul cobora descrierea sub AA
//     (~1,96:1 pe tema cafe). Culoarea avertismentului e `error` din TEMĂ
//     (PUB.error), trecută prin `legibleOn` pe PUB.bg — un hex, nu un var().
//     Învelișul are și un CONTUR în aceeași culoare: semnalul care rămâne pe
//     layout-urile fără imagine (rândul minimal, produse fără poză), unde
//     estomparea imaginii nu are pe ce acționa (AMK3). Un produs pe care filtrul
//     nu-l poate judeca (`allergensUnconfirmed`) primește nota neutră „Alergeni
//     neconfirmați”, fără contur: nu e conflict, dar nici sigur (AUN1);
//   * `CartLineAllergens`: alergenii unei linii din coș (/q, /m, „Lista mea”) —
//     lista întreagă, plus aceleași două semnale când filtrul e pornit (ACL1).
// Toate textele trec prin T()/Tf() și `allergenLabel` (GI2, cele 7 limbi).
// ─────────────────────────────────────────────────────────────

interface FilterPUB {
  bg: string
  surface: string
  text: string
  text2: string
  text3: string
  border: string
}

export function AllergenFilterBar({
  filter,
  onToggle,
  onSetHide,
  onClear,
  hiddenCount,
  lang = 'ro',
  accent,
  PUB,
  fontFamily,
}: {
  filter: AllergenFilterState
  onToggle: (id: string) => void
  onSetHide: (hide: boolean) => void
  onClear: () => void
  /** Câte produse ascunde filtrul în lista afișată acum (0 = nimic de spus). */
  hiddenCount: number
  lang?: string
  accent: string
  PUB: FilterPUB
  fontFamily: string
}) {
  const [open, setOpen] = useState(false)
  const panelId = useId()
  const n = filter.avoid.length
  const accentInk = legibleOn(accent, PUB.bg)
  const onAccent = readableTextOn(accent, PUB.text)
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontFamily }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => setOpen((o) => !o)}
          data-testid="allergen-filter-toggle"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 8,
            minHeight: 40,
            padding: '8px 14px',
            borderRadius: 999,
            border: `1px solid ${n > 0 ? accent : PUB.border}`,
            background: n > 0 ? `${accent}1A` : PUB.surface,
            color: n > 0 ? accentInk : PUB.text2,
            fontFamily,
            fontSize: 14,
            fontWeight: 600,
            cursor: 'pointer',
          }}
        >
          <Icon name="alert" size={18} />
          <span>{T(lang, 'allergen_filter_btn')}</span>
          {n > 0 && (
            <span
              style={{
                minWidth: 22,
                height: 22,
                borderRadius: 11,
                padding: '0 6px',
                background: accent,
                color: onAccent,
                fontSize: 12,
                fontWeight: 700,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              {n}
            </span>
          )}
        </button>
        {hiddenCount > 0 && (
          <span role="status" style={{ fontSize: 13, color: PUB.text2 }}>
            {Tf(lang, 'allergen_hidden_count', { n: hiddenCount })}
          </span>
        )}
      </div>
      {!open && n > 0 && (
        <div style={{ fontSize: 12, lineHeight: 1.5, color: PUB.text2 }}>
          {T(lang, 'allergen_filter_disclaimer')}
        </div>
      )}
      {open && (
        <div
          id={panelId}
          role="group"
          aria-label={T(lang, 'allergen_filter_title')}
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
            padding: 14,
            borderRadius: 14,
            border: `1px solid ${PUB.border}`,
            background: PUB.surface,
          }}
        >
          <div style={{ fontSize: 15, fontWeight: 700, color: PUB.text }}>
            {T(lang, 'allergen_filter_title')}
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            {ALLERGENS.map((a) => {
              const on = filter.avoid.includes(a.id)
              return (
                <button
                  key={a.id}
                  type="button"
                  aria-pressed={on}
                  data-allergen={a.id}
                  onClick={() => onToggle(a.id)}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    minHeight: 40,
                    padding: '6px 12px',
                    borderRadius: 999,
                    border: `1px solid ${on ? accent : PUB.border}`,
                    background: on ? accent : PUB.bg,
                    color: on ? onAccent : PUB.text,
                    fontFamily,
                    fontSize: 13,
                    fontWeight: on ? 700 : 500,
                    cursor: 'pointer',
                  }}
                >
                  {allergenLabel(lang, a.id, a.label)}
                </button>
              )
            })}
          </div>
          <label
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              fontSize: 14,
              color: PUB.text,
              cursor: n > 0 ? 'pointer' : 'not-allowed',
              opacity: n > 0 ? 1 : 0.55,
            }}
          >
            <input
              type="checkbox"
              checked={filter.hide}
              disabled={n === 0}
              onChange={(e) => onSetHide(e.target.checked)}
              style={{ width: 20, height: 20, accentColor: accent }}
            />
            <span>{T(lang, 'allergen_filter_hide')}</span>
          </label>
          {n > 0 && (
            <button
              type="button"
              onClick={onClear}
              style={{
                alignSelf: 'flex-start',
                background: 'none',
                border: 'none',
                padding: '6px 0',
                minHeight: 32,
                color: accentInk,
                fontFamily,
                fontSize: 13,
                fontWeight: 700,
                textDecoration: 'underline',
                textUnderlineOffset: 3,
                cursor: 'pointer',
              }}
            >
              {T(lang, 'allergen_filter_clear')}
            </button>
          )}
          <div style={{ fontSize: 12, lineHeight: 1.5, color: PUB.text2 }}>
            {T(lang, 'allergen_filter_disclaimer')}
          </div>
        </div>
      )}
    </div>
  )
}

export function AllergenMark({
  conflicts,
  unconfirmed = false,
  lang = 'ro',
  PUB,
  radius = 10,
  style,
  children,
}: {
  /** Alergenii evitați pe care îi conține produsul (`allergenConflicts`). */
  conflicts: readonly string[]
  /** Filtrul e pornit, dar nu poate judeca produsul (`allergensUnconfirmed`). */
  unconfirmed?: boolean
  lang?: string
  /** `error` = `theme.colors.error` (hex): tokenul de eroare al temei. */
  PUB: { bg: string; error: string; text2?: string }
  /**
   * Raza conturului = raza EXACTĂ a cardului învelit (ex. `Math.min(theme.radius, 16)`),
   * ca avertismentul să urmeze colțul cardului pe orice temă (rază mare sau 0).
   * Implicit 10 pentru rândurile fără colțuri proprii (listă, minimal).
   */
  radius?: number
  /** Stil pe învelișul cu conflict (ex. lățimea fixă a unui tile din carusel). */
  style?: CSSProperties
  children: ReactNode
}) {
  if (conflicts.length === 0) {
    if (!unconfirmed) return <>{children}</>
    return (
      <div
        data-allergen-unconfirmed="true"
        style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0, ...style }}
      >
        <div>{children}</div>
        <div style={{ fontSize: 12, color: PUB.text2, lineHeight: 1.4, padding: '0 4px' }}>
          {T(lang, 'allergen_unconfirmed')}
        </div>
      </div>
    )
  }
  const list = allergenEntries(conflicts, lang)
    .map((e) => e.label)
    .join(', ')
  const ink = legibleOn(PUB.error, PUB.bg)
  return (
    <div
      data-allergen-conflict="true"
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 4,
        minWidth: 0,
        // Semnal ne-bazat pe opacitate, valabil și fără imagine (rândul minimal,
        // produse fără poză): contur în culoarea avertismentului. `outline` nu
        // ocupă loc în layout și nu atinge contrastul textului; offset NEGATIV
        // = desenat înăuntru, ca un carusel cu overflow să nu-l taie.
        outline: `2px solid ${ink}`,
        outlineOffset: -2,
        borderRadius: radius,
        ...style,
      }}
    >
      <div>{children}</div>
      <div
        style={{
          display: 'flex',
          gap: 4,
          fontSize: 12,
          fontWeight: 700,
          color: ink,
          lineHeight: 1.4,
          padding: '0 4px',
        }}
      >
        <Icon name="alert" size={16} />
        {Tf(lang, 'allergen_contains', { list })}
      </div>
    </div>
  )
}

/**
 * Alergenii unei linii din coș. Coșul e ultimul ecran dinaintea trimiterii, iar
 * linia poate fi mai veche decât filtrul (adăugată întâi, alergia aleasă după),
 * deci cardul marcat din meniu nu ajunge. Lista e cea ÎNTREAGĂ, cu sau fără
 * filtru; cu filtrul pornit se adaugă „Conține: …” sau „neconfirmați”. Un produs
 * fără alergeni declarați și fără filtru nu primește nimic, ca pe card.
 */
export function CartLineAllergens({
  allergens,
  avoid,
  lang = 'ro',
  PUB,
}: {
  /** Alergenii produsului din meniul de acum; lipsă = produsul nu mai e în meniu. */
  allergens: readonly string[] | null | undefined
  /** Alergenii evitați de oaspete (`filter.avoid`). */
  avoid: readonly string[]
  lang?: string
  PUB: { bg: string; error: string; text2: string }
}) {
  const list = allergenListLabel(allergens, lang)
  const conflicts = allergenEntries(allergenConflicts(allergens, avoid), lang)
  const unconfirmed = allergensUnconfirmed(allergens, avoid)
  if (list === null && !unconfirmed) return null
  return (
    <div
      data-testid="cart-line-allergens"
      style={{ fontSize: 12, lineHeight: 1.45, color: PUB.text2, marginTop: 3 }}
    >
      {list !== null && <div>{list}</div>}
      {conflicts.length > 0 && (
        <div style={{ display: 'flex', gap: 4, fontWeight: 700, color: legibleOn(PUB.error, PUB.bg) }}>
          <Icon name="alert" size={16} />
          {Tf(lang, 'allergen_contains', { list: conflicts.map((e) => e.label).join(', ') })}
        </div>
      )}
      {unconfirmed && <div>{T(lang, 'allergen_unconfirmed')}</div>}
    </div>
  )
}

import { memo } from 'react'
import type { Product } from '../../lib/qr'
import { hasMandatoryModifierGroups } from '../../lib/qr'
import type { MenuTheme } from '../../lib/themes'
import { readableTextOn } from '../../lib/themes'
import { menuType } from '../../lib/menuType'
import { fmtAmount, fmtPrice, currencyLabel, splitPrice, type MenuCurrency } from '../../lib/currency'
import { BlurImage } from '../ui/BlurImage'
import { AllergenNames } from './AllergenNames'
import { allergenListLabel } from '../../lib/allergens'
import { DIETARY_TAGS } from '../../lib/constants'
import { T } from '../../lib/publicMenuStrings'
import { Tf, dietaryLabel } from '../../lib/guestI18n'
import ProductMinimalRow from './ProductMinimalRow'

// ─────────────────────────────────────────────────────────────
// ProductPhotoCard — card de produs FOTO-FIRST pentru layout-ul „Foto-first"
// (stil Eker): imagine mare full-width (4:3, blur-up), overlay gradient jos cu
// numele (serif, alb) + prețul PE poză; badge-uri (reducere/tag-uri dietetice/
// „opțiuni") ca pastile glass peste poză. Tap oriunde pe card → EXACT același
// `onOpen` ca ProductGridCard (deschide ProductSheet cu opțiunile).
//
// Produsele FĂRĂ imagine NU primesc un card gol: cad pe un rând compact tip
// listă (delegăm către ProductMinimalRow — aceeași interfață, aceeași logică
// de preț/quick-add), ca meniul mixt poze/fără-poze să rămână scanabil.
//
// Pur prezentațional: primește produsul + callback-uri, fără fetch/RPC/logică
// de business. Se randează într-o coloană full-width (vezi consumatorii).
//
// A11y: zona poză+text e un `<button>` real; quick-add-ul e un `<button>`
// SEPARAT (frate, poziționat absolut peste poză) — fără buton nested. Blocul
// de preț are `aria-label`, fragmentele vizuale sunt `aria-hidden`. Textul de
// pe overlay e alb pe scrim negru (lizibil pe orice poză); textul de pe accent
// (quick-add) e calculat cu `readableTextOn` (alb pică AA pe accente deschise).
// Fără animații proprii — doar `.pressable` (global.css respectă
// prefers-reduced-motion) și blur-up-ul din BlurImage.
// ─────────────────────────────────────────────────────────────

interface PublicColors {
  bg: string
  surface: string
  text: string
  text2: string
  text3: string
  border: string
  borderStrong: string
}

interface ProductPhotoCardProps {
  product: Product
  onOpen: (p: Product) => void
  onQuickAdd: (p: Product) => void
  canAdd: boolean
  happyHourPct?: number
  accent: string
  PUB: PublicColors
  theme: MenuTheme
  /** Moneda meniului (mig 205/206) — default 'RON' păstrează afișarea istorică. */
  currency?: MenuCurrency
  /** Limba aleasă de oaspete — default 'ro' (call-site-urile istorice). */
  lang?: string
}

const FS_MICRO = 11
const FS_SMALL = 13
const FS_PRICE = 22

// Panoul de sub textele mici de pe poză (alergeni, etichete dietetice,
// reducere): textul alb trece AA (4,5:1) și peste o poză complet albă, unde
// gradientul nu ajunge. Sub ~0,55 nu mai trece.
const PHOTO_PANEL = 'rgba(0,0,0,0.62)'

function ProductPhotoCard({
  product,
  onOpen,
  onQuickAdd,
  canAdd,
  happyHourPct = 0,
  accent,
  PUB,
  theme,
  currency = 'RON',
  lang = 'ro',
}: ProductPhotoCardProps) {
  // Fără imagine → rând compact tip listă (nu card gol). Aceeași interfață,
  // aceleași callback-uri — și ACEEAȘI limbă (mig 313: fără `lang`, rândul
  // cădea pe română, deci „Epuizat” apărea în RO pe un meniu în engleză).
  if (!product.image_url) {
    return (
      <ProductMinimalRow
        product={product}
        onOpen={onOpen}
        onQuickAdd={onQuickAdd}
        canAdd={canAdd}
        happyHourPct={happyHourPct}
        accent={accent}
        PUB={PUB}
        theme={theme}
        currency={currency}
        lang={lang}
      />
    )
  }

  const t = menuType(theme.fonts)

  const isSoldOut = product.is_sold_out
  // Minim efectiv > 0 (is_required SAU min_select > 0) → quick-add interzis,
  // produsul se deschide în sheet (serverul respinge sub minim, mig 191).
  const hasRequiredMods = hasMandatoryModifierGroups(product.modifier_groups)

  const allTags = product.dietary_tags ?? []
  const shownTags = allTags.slice(0, 2)

  const pct = Number.isFinite(happyHourPct) ? Math.min(100, Math.max(0, happyHourPct)) : 0
  const basePrice = Number.isFinite(product.price) && product.price > 0 ? product.price : 0
  const hasDiscount = pct > 0 && !isSoldOut
  const effectivePrice = hasDiscount ? basePrice * (1 - pct / 100) : basePrice
  // Întregul (cu separatorul de mii) și zecimalele (cu separatorul limbii)
  // din `splitPrice` — aceeași rotunjire zecimală ca `fmtPrice` (lotul M2):
  // 19.999999999999996 → „20” + „,00”, nu „19” + „,00”.
  const { whole: priceInt, fraction: priceFrac } = splitPrice(effectivePrice, currency, lang)

  // Pe overlay-ul întunecat totul e alb (scrim-ul garantează contrastul);
  // reducerea primește verdele deschis din pastila de status a hero-ului
  // (#7BE093 — verzii „success" ai temelor sunt mid-tone și pică pe negru).
  const priceColor = hasDiscount ? '#7BE093' : '#FFFFFF'

  const priceLabel = hasDiscount
    ? Tf(lang, 'price_discounted_aria', {
        price: fmtPrice(effectivePrice, currency, lang),
        base: fmtPrice(basePrice, currency, lang),
      })
    : `${hasRequiredMods ? `${T(lang, 'price_from')} ` : ''}${fmtPrice(effectivePrice, currency, lang)}`

  return (
    <div
      data-testid="product-photo-card"
      style={{
        position: 'relative',
        borderRadius: Math.min(theme.radius, 18),
        overflow: 'hidden',
        background: PUB.surface,
        border: `1px solid ${PUB.border}`,
        opacity: isSoldOut ? 0.6 : 1,
      }}
    >
      {/* Buton real „deschide produs" pe TOT cardul. Quick-add-ul rămâne buton
          SEPARAT (frate, mai jos) — fără buton nested. */}
      <button
        type="button"
        className={isSoldOut ? undefined : 'pressable'}
        disabled={isSoldOut}
        onClick={() => {
          if (!isSoldOut) onOpen(product)
        }}
        // Eticheta butonului ÎNLOCUIEȘTE conținutul pentru cititorul de ecran,
        // deci alergenii (numele dinăuntru) se repetă aici.
        aria-label={[
          Tf(lang, 'view_details_named', { name: product.name }),
          allergenListLabel(product.allergens, lang),
        ]
          .filter(Boolean)
          .join('. ')}
        style={{
          display: 'block',
          position: 'relative',
          width: '100%',
          padding: 0,
          margin: 0,
          border: 'none',
          background: 'none',
          textAlign: 'left',
          cursor: isSoldOut ? 'default' : 'pointer',
        }}
      >
        {/* Poza mare 4:3 (span, nu div: în <button> e permis doar phrasing
            content în HTML valid). 4:3 e MINIMUL: textul stă în flux, deci
            zona crește cu el. Ancorat absolut, un produs cu mulți alergeni ar
            depăși poza pe un telefon îngust și cardul i-ar tăia lista. */}
        <span
          style={{
            position: 'relative',
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'flex-end',
            width: '100%',
            aspectRatio: '4 / 3',
          }}
        >
          {/* Originalul, nu thumb-ul: cardul-poză ocupă toată lățimea (~390px,
              ~780px la DPR 2), iar thumb-ul de ~320px s-ar vedea neclar. */}
          <BlurImage
            src={product.image_url}
            alt={product.name}
            style={{ position: 'absolute', inset: 0 }}
            skeleton
            width={1200}
            height={900}
          />

          {/* Scrim gradient jos — garantează lizibilitatea numelui/prețului alb
              peste ORICE poză (inclusiv poze deschise). */}
          <span
            aria-hidden
            style={{
              position: 'absolute',
              left: 0,
              right: 0,
              bottom: 0,
              height: '62%',
              background:
                'linear-gradient(180deg, rgba(0,0,0,0) 0%, rgba(0,0,0,0.35) 42%, rgba(0,0,0,0.78) 100%)',
              pointerEvents: 'none',
            }}
          />

          {/* „Epuizat”: estomparea stă SUB text, iar pastila în flux, sus.
              Centrată peste poză, acoperea numele alergenilor — iar butonul e
              dezactivat, deci oaspetele nu le putea citi nici în foaie. */}
          {isSoldOut && (
            <span
              aria-hidden
              style={{ position: 'absolute', inset: 0, background: 'rgba(0,0,0,0.35)' }}
            />
          )}
          {isSoldOut && (
            <span
              style={{
                ...t.label,
                position: 'relative',
                alignSelf: 'flex-start',
                // `auto` jos: pastila rămâne sus, textul rămâne ancorat jos.
                margin: '12px 14px auto',
                color: '#fff',
                background: PHOTO_PANEL,
                padding: '5px 12px',
                borderRadius: 100,
              }}
            >
              {T(lang, 'sold_out')}
            </span>
          )}

          {/* Nume + preț + badge-uri PE poză, ancorate jos. paddingRight lasă
              loc quick-add-ului circular din colțul din dreapta-jos. */}
          <span
            style={{
              position: 'relative',
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
              padding: canAdd && !isSoldOut ? '12px 68px 14px 14px' : '12px 14px 14px',
            }}
          >
            {/* Badge-uri glass peste poză (max 2 tag-uri + reducere + opțiuni). */}
            {(shownTags.length > 0 || hasDiscount || hasRequiredMods) && (
              <span style={{ display: 'flex', gap: 5, flexWrap: 'wrap', alignItems: 'center' }}>
                {hasDiscount && (
                  <PhotoBadge label={`-${Math.round(pct)}%`} color="#7BE093" fonts={theme.fonts} />
                )}
                {shownTags.map((tagId) => (
                  <PhotoTagBadge key={tagId} tagId={tagId} fonts={theme.fonts} lang={lang} />
                ))}
                {hasRequiredMods && !isSoldOut && (
                  <PhotoBadge label={T(lang, 'options_hint')} color="#FFFFFF" fonts={theme.fonts} />
                )}
              </span>
            )}

            {/* Alergenii: toți, mereu (UE 1169/2011 — înainte de „+”). */}
            <AllergenNames
              allergens={product.allergens}
              lang={lang}
              color="#fff"
              backdrop={PHOTO_PANEL}
              fontFamily={theme.fonts.body}
            />

            <span
              style={{
                ...t.cardTitle,
                fontSize: 19,
                color: '#fff',
                textShadow: '0 1px 2px rgba(0,0,0,0.55), 0 2px 12px rgba(0,0,0,0.4)',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                display: '-webkit-box',
                WebkitLineClamp: 2,
                WebkitBoxOrient: 'vertical',
              }}
            >
              {product.name}
            </span>

            {/* Preț pe poză — split întreg/zecimale, ca pe celelalte carduri. */}
            <span
              aria-label={priceLabel}
              style={{ display: 'flex', alignItems: 'baseline', gap: 2 }}
            >
              {hasRequiredMods && (
                <span
                  aria-hidden
                  style={{
                    fontFamily: theme.fonts.heading,
                    fontStyle: 'italic',
                    fontSize: FS_MICRO,
                    color: 'rgba(255,255,255,0.85)',
                    marginRight: 4,
                  }}
                >
                  {T(lang, 'price_from_lc')}
                </span>
              )}
              {hasDiscount && (
                <span
                  aria-hidden
                  style={{
                    fontFamily: theme.fonts.heading,
                    fontSize: FS_SMALL,
                    fontWeight: 600,
                    color: 'rgba(255,255,255,0.75)',
                    textDecoration: 'line-through',
                    marginRight: 4,
                    lineHeight: 1,
                  }}
                >
                  {fmtAmount(basePrice, currency, lang)}
                </span>
              )}
              <span
                aria-hidden
                style={{
                  ...t.price,
                  fontSize: FS_PRICE,
                  color: priceColor,
                  lineHeight: 1,
                  textShadow: '0 1px 6px rgba(0,0,0,0.5)',
                }}
              >
                {priceInt}
              </span>
              <span
                aria-hidden
                style={{
                  fontFamily: theme.fonts.heading,
                  fontSize: FS_SMALL,
                  fontWeight: 600,
                  color: 'rgba(255,255,255,0.92)',
                  lineHeight: 1,
                }}
              >
                {priceFrac}
              </span>
              <span
                aria-hidden
                style={{
                  fontFamily: theme.fonts.body,
                  fontSize: FS_MICRO,
                  fontWeight: 500,
                  color: 'rgba(255,255,255,0.92)',
                  marginLeft: 4,
                  letterSpacing: '0.04em',
                }}
              >
                {currencyLabel(currency)}
              </span>
            </span>
          </span>
        </span>
      </button>

      {/* Quick-add circular 44px — buton SEPARAT (frate al butonului „deschide",
          NU nested), în colțul din dreapta-jos al pozei. */}
      {canAdd && !isSoldOut && (
        <button
          type="button"
          className="pressable"
          onClick={(e) => {
            // Frate (nu descendent) al butonului „deschide" — stopPropagation
            // e doar defensiv, click-ul nu are unde să bubble spre onOpen.
            e.stopPropagation()
            if (hasRequiredMods) onOpen(product)
            else onQuickAdd(product)
          }}
          aria-label={Tf(lang, 'add_named', { name: product.name })}
          style={{
            position: 'absolute',
            right: 12,
            bottom: 12,
            width: 44,
            height: 44,
            borderRadius: '50%',
            background: accent,
            color: readableTextOn(accent, PUB.text),
            border: '2px solid rgba(255,255,255,0.9)',
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: 22,
            lineHeight: 1,
            boxShadow: '0 2px 8px rgba(0,0,0,0.3)',
            zIndex: 2,
          }}
        >
          <span aria-hidden style={{ display: 'block', transform: 'translateY(-1px)' }}>
            +
          </span>
        </button>
      )}
    </div>
  )
}

export default memo(ProductPhotoCard)

// ── Badge glass generic pe poză (text alb/colorat pe negru translucid) ──
function PhotoBadge({
  label,
  color,
  fonts,
}: {
  label: string
  color: string
  fonts: MenuTheme['fonts']
}) {
  return (
    <span
      style={{
        fontFamily: fonts.body,
        fontSize: 10,
        fontWeight: 700,
        color,
        background: PHOTO_PANEL,
        padding: '3px 8px',
        borderRadius: 100,
        border: '1px solid rgba(255,255,255,0.28)',
        textTransform: 'uppercase',
        letterSpacing: '0.08em',
        whiteSpace: 'nowrap',
      }}
    >
      {label}
    </span>
  )
}

// ── Badge dietetic glass (eticheta din DIETARY_TAGS, alb pe poză) ──
function PhotoTagBadge({
  tagId,
  fonts,
  lang,
}: {
  tagId: string
  fonts: MenuTheme['fonts']
  lang: string
}) {
  const tag = DIETARY_TAGS.find((d) => d.id === tagId)
  if (!tag) return null
  return (
    <span
      style={{
        fontFamily: fonts.body,
        fontSize: 10,
        fontWeight: 600,
        color: '#fff',
        background: PHOTO_PANEL,
        padding: '3px 8px',
        borderRadius: 100,
        border: '1px solid rgba(255,255,255,0.28)',
        textTransform: 'uppercase',
        letterSpacing: '0.08em',
        whiteSpace: 'nowrap',
      }}
    >
      {dietaryLabel(lang, tag.id, tag.label)}
    </span>
  )
}

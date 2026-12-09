// src/i18n/format.ts — bani, ore și date pentru ecranele personalului
// (lotul L0b). Trei axe separate, deliberat:
//   - LIMBA utilizatorului dă forma (separatori, numele lunii, 12h/24h);
//   - MONEDA restaurantului dă simbolul (o sumă în lei rămâne în lei pentru un
//     ospătar francez — nu se convertește nimic);
//   - FUSUL restaurantului dă ora (un manager în concediu vede ora LOCALULUI).
// Ora în română e BYTE-identică cu `formatTimeInZone`. Banii (lotul M2) au o
// singură sursă a formei, `formatMoneyInLocale` (lib/currency.ts): separatorii
// limbii („1.234,50 lei” în română, „1,234.50 lei” în engleză) și simbolul
// MONEDEI în poziția ei — aceeași convenție ca meniul oaspetelui.
import { formatAmountInLocale, formatMoneyInLocale, resolveMenuCurrency } from '../lib/currency'
import { DEFAULT_RESTAURANT_TZ, formatTimeInZone, safeTimeZone } from '../lib/dates'
import type { StaffLang } from './langs'

const DEFAULT_LOCALE: Record<StaffLang, string> = {
  ro: 'ro-RO',
  en: 'en-GB',
  fr: 'fr-FR',
  de: 'de-DE',
}

/** Eticheta BCP 47 pentru formatare: limba + țara restaurantului când motorul
 *  are date EXACT pentru ea (en + US → en-US, ora în 12h), altfel varianta
 *  europeană (en-GB/fr-FR/de-DE). Depinde de datele ICU ale motorului. */
export function staffLocale(lang: StaffLang, country?: string | null): string {
  const c = typeof country === 'string' && /^[A-Za-z]{2}$/.test(country) ? country.toUpperCase() : null
  if (c) {
    const candidate = `${lang}-${c}`
    try {
      // `supportedLocalesOf` taie subetichetele (en-MD → „en”, adică formatul
      // american), deci întrebăm ce a REZOLVAT efectiv motorul: doar o potrivire
      // exactă pe țară câștigă, altfel varianta europeană de mai jos.
      if (new Intl.DateTimeFormat(candidate).resolvedOptions().locale === candidate) return candidate
    } catch {
      /* etichetă respinsă de Intl — varianta implicită */
    }
  }
  return DEFAULT_LOCALE[lang]
}

export interface StaffFormatters {
  /** Suma în moneda restaurantului (cod ISO 4217; necunoscut → RON), cu
   *  separatorii limbii. `whole` = fără zecimale (cifrele compacte de pe hartă).
   *  Sumă nevalidă → „—”. Doar AFIȘARE: nu se parsează înapoi. */
  money: (amount: number | null | undefined, currency?: string | null, opts?: { whole?: boolean }) => string
  /** Doar numărul, cu zecimalele monedei și separatorii limbii — pentru
   *  șabloanele care au deja simbolul („Total: {amount} lei”). `whole` = fără
   *  zecimale (gradațiile unei axe de grafic). */
  amount: (amount: number | null | undefined, currency?: string | null, opts?: { whole?: boolean }) => string
  /** Ora (HH:mm în română) în fusul restaurantului; ISO invalid → ''. */
  time: (iso: string | null | undefined, timeZone?: string | null) => string
  /** Data scurtă în fusul restaurantului; ISO invalid → ''. */
  date: (iso: string | null | undefined, timeZone?: string | null) => string
}

function parse(iso: string | null | undefined): number | null {
  if (!iso) return null
  const t = Date.parse(iso)
  return Number.isNaN(t) ? null : t
}

export function makeFormatters(lang: StaffLang, country?: string | null): StaffFormatters {
  const locale = staffLocale(lang, country)
  return {
    money: (amount, currency, opts) => formatMoneyInLocale(amount, resolveMenuCurrency(currency), locale, opts),
    amount: (amount, currency, opts) => formatAmountInLocale(amount, resolveMenuCurrency(currency), locale, opts),
    time: (iso, timeZone) => {
      const tz = safeTimeZone(timeZone ?? DEFAULT_RESTAURANT_TZ)
      if (lang === 'ro') return formatTimeInZone(iso, tz)
      const t = parse(iso)
      if (t === null) return ''
      return new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', timeZone: tz }).format(t)
    },
    date: (iso, timeZone) => {
      const t = parse(iso)
      if (t === null) return ''
      const tz = safeTimeZone(timeZone ?? DEFAULT_RESTAURANT_TZ)
      return new Intl.DateTimeFormat(locale, {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        timeZone: tz,
      }).format(t)
    },
  }
}

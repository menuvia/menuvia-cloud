// ─────────────────────────────────────────────────────────────
// currency.ts — afișarea prețurilor în meniul client (mig 205)
// ─────────────────────────────────────────────────────────────
// Fundația expansiunii internaționale pe planurile 1–2 (docs/PLAN_1M.md):
// meniul e deja în 7 limbi, moneda vine din `restaurants.currency` (mig 007, activată în mig 205).
// DOAR afișare — abonamentele Stripe și fiscalizarea RO nu trec pe aici.
//
// Convenție de afișare: RON ca sufix „12,50 lei” (ca peste tot în piața RO);
// restul monedelor folosesc simbolul standard prefixat/sufixat după uzanța
// locală. Forma NUMĂRULUI (separatorii) urmează limba cititorului (lotul M2).

export const MENU_CURRENCIES = ['RON', 'EUR', 'HUF', 'BGN', 'MDL', 'USD', 'GBP'] as const
export type MenuCurrency = (typeof MENU_CURRENCIES)[number]

interface CurrencyDisplay {
  /** Eticheta afișată lângă preț. */
  symbol: string
  /** Simbol înainte (true) sau după sumă (false). */
  prefix: boolean
  /** Zecimale afișate (HUF se afișează întreg, ca în piața maghiară). */
  decimals: number
}

const DISPLAY: Record<MenuCurrency, CurrencyDisplay> = {
  RON: { symbol: 'lei', prefix: false, decimals: 2 },
  EUR: { symbol: '€', prefix: false, decimals: 2 },
  HUF: { symbol: 'Ft', prefix: false, decimals: 0 },
  BGN: { symbol: 'лв', prefix: false, decimals: 2 },
  MDL: { symbol: 'lei', prefix: false, decimals: 2 },
  USD: { symbol: '$', prefix: true, decimals: 2 },
  GBP: { symbol: '£', prefix: true, decimals: 2 },
}

/** Coerce jsonb/text din DB la o monedă suportată; orice altceva → RON. */
export function resolveMenuCurrency(raw: unknown): MenuCurrency {
  return typeof raw === 'string' && (MENU_CURRENCIES as readonly string[]).includes(raw)
    ? (raw as MenuCurrency)
    : 'RON'
}

// ── Forma numărului (lotul M2) ──
// Separatorul de mii și cel zecimal urmează LIMBA celui care citește: oaspetele
// — limba aleasă a meniului (`menuLang`); personalul — `useUiLang().lang`, prin
// `fmt.money` (src/i18n/format.ts). Româna e implicită: „1.234,50 lei”.
// Simbolul și poziția lui rămân ale MONEDEI (tabela de mai sus): o sumă în lei
// rămâne „… lei” și pentru un englez, nu devine „RON 12.50”.
// Rotunjirea e cea ZECIMALĂ, cu jumătatea în sus (`Intl`, halfExpand pe
// reprezentarea zecimală a numărului) — aceeași ca `parseDecimalCents`
// (lib/decimal.ts) și ca `numeric(…, 2)` din Postgres: 1,005 → „1,01”, unde
// vechiul `toFixed(2)` dădea „1.00” (1,005 nu există în binar).
// ȘIRUL AFIȘAT NU SE PARSEAZĂ ÎNAPOI: un câmp de sumă se umple din număr
// (`String(n)` / `centsText`) și se citește cu `parseDecimalInput`.

/** Limbile meniului → eticheta BCP 47 a formatului de număr. */
const GUEST_NUMBER_LOCALE: Record<string, string> = {
  ro: 'ro-RO',
  en: 'en-GB',
  de: 'de-DE',
  fr: 'fr-FR',
  it: 'it-IT',
  hu: 'hu-HU',
  es: 'es-ES',
}

/** Eticheta de format pentru o limbă a meniului; lipsă → română, necunoscută →
 *  engleză (aceeași rezervă ca textele, `T()` din publicMenuStrings). */
export function guestNumberLocale(lang?: string | null): string {
  if (lang == null || lang === '') return 'ro-RO'
  return GUEST_NUMBER_LOCALE[lang.slice(0, 2).toLowerCase()] ?? 'en-GB'
}

const numberFormats = new Map<string, Intl.NumberFormat>()

function numberFormat(locale: string, decimals: number): Intl.NumberFormat {
  const key = `${locale}|${decimals}`
  let f = numberFormats.get(key)
  if (!f) {
    try {
      f = new Intl.NumberFormat(locale, { minimumFractionDigits: decimals, maximumFractionDigits: decimals })
    } catch {
      // Etichetă respinsă de Intl: forma românească, nu o excepție în randare.
      f = new Intl.NumberFormat('ro-RO', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })
    }
    numberFormats.set(key, f)
  }
  return f
}

/** Numărul fără simbol, în forma `locale`. Fără „-0,00”: o sumă care se
 *  rotunjește la zero se afișează fără semn. */
function formatNumber(amount: number, decimals: number, locale: string): string {
  const f = numberFormat(locale, decimals)
  const abs = f.format(Math.abs(amount))
  return amount < 0 && /[1-9]/.test(abs) ? f.format(amount) : abs
}

/** Sumă nevalidă (NaN, ±Infinity, lipsă) → liniuța, nu „NaN lei”. */
const INVALID_AMOUNT = '—'

function isAmount(amount: unknown): amount is number {
  return typeof amount === 'number' && Number.isFinite(amount)
}

/**
 * Suma cu simbolul monedei, în forma etichetei BCP 47 date (`staffLocale` la
 * personal). Sursa unică a formei; `fmtPrice` e varianta oaspetelui.
 */
export function formatMoneyInLocale(
  amount: number | null | undefined,
  currency: MenuCurrency,
  locale: string,
  opts?: { whole?: boolean },
): string {
  if (!isAmount(amount)) return INVALID_AMOUNT
  const d = DISPLAY[currency]
  const value = formatNumber(amount, opts?.whole ? 0 : d.decimals, locale)
  return d.prefix ? `${d.symbol}${value}` : `${value} ${d.symbol}`
}

/**
 * Prețul pentru meniul client, în limba meniului: `fmtPrice(1234.5)` →
 * „1.234,50 lei”, `fmtPrice(12.5, 'EUR', 'en')` → „12.50 €”,
 * `fmtPrice(1200, 'HUF', 'hu')` → „1200 Ft” (în română „1.200 Ft”). Fără
 * limbă → română.
 */
export function fmtPrice(amount: number, currency: MenuCurrency = 'RON', lang?: string | null): string {
  return formatMoneyInLocale(amount, currency, guestNumberLocale(lang))
}

/**
 * Diferența de preț a unei opțiuni/extra, cu semn: „+3,00 lei”, „−5,00 lei”
 * (lotul O4b, OPT-12 — o opțiune care scade prețul nu mai apare fără preț).
 */
export function fmtPriceDelta(delta: number, currency: MenuCurrency = 'RON', lang?: string | null): string {
  return `${delta < 0 ? '−' : '+'}${fmtPrice(Math.abs(delta), currency, lang)}`
}

/** Doar numărul (fără simbol), în forma etichetei BCP 47 — pentru textele în
 *  care simbolul e deja în șablon („Total: {amount} lei”). `whole` = fără
 *  zecimale (gradațiile axei de venit din Statistici). */
export function formatAmountInLocale(
  amount: number | null | undefined,
  currency: MenuCurrency,
  locale: string,
  opts?: { whole?: boolean },
): string {
  if (!isAmount(amount)) return INVALID_AMOUNT
  return formatNumber(amount, opts?.whole ? 0 : DISPLAY[currency].decimals, locale)
}

/** Doar numărul (fără simbol), în limba meniului — prețul tăiat din carduri. */
export function fmtAmount(amount: number, currency: MenuCurrency = 'RON', lang?: string | null): string {
  return formatAmountInLocale(amount, currency, guestNumberLocale(lang))
}

/**
 * Prețul despărțit pentru layout-ul „split” al cardurilor (întreg mare +
 * zecimale mici): `whole` = „1.234”, `fraction` = „,50” (cu separatorul
 * limbii; gol pentru monedele fără zecimale). Lipite, dau exact `fmtAmount`.
 */
export function splitPrice(
  amount: number,
  currency: MenuCurrency = 'RON',
  lang?: string | null,
): { whole: string; fraction: string } {
  const text = fmtAmount(amount, currency, lang)
  if (currencyDecimals(currency) === 0 || text === INVALID_AMOUNT) return { whole: text, fraction: '' }
  let decimal = '.'
  for (const p of numberFormat(guestNumberLocale(lang), 2).formatToParts(1.5)) {
    if (p.type === 'decimal') decimal = p.value
  }
  const at = text.lastIndexOf(decimal)
  return at < 0 ? { whole: text, fraction: '' } : { whole: text.slice(0, at), fraction: text.slice(at) }
}

/**
 * Eticheta de monedă pentru layout-ul „split" al cardurilor de produs
 * (întreg mare + zecimale mici + etichetă). În carduri eticheta stă mereu
 * DUPĂ număr, indiferent de monedă — lizibil universal; formatul canonic
 * cu prefix ($/£) rămâne în fmtPrice (aria-labels, totaluri pe un rând).
 */
export function currencyLabel(currency: MenuCurrency = 'RON'): string {
  return DISPLAY[currency].symbol
}

/** Zecimalele monedei (HUF = 0) — `splitPrice` nu are fracție când e 0. */
export function currencyDecimals(currency: MenuCurrency = 'RON'): number {
  return DISPLAY[currency].decimals
}

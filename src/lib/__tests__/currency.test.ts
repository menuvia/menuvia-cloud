// Teste pe afișarea prețurilor multi-monedă (mig 205) — fundația
// expansiunii internaționale pe planurile 1-2 (docs/PLAN_1M.md) — și pe forma
// numărului în limba cititorului (lotul M2).
//   M2F1  româna e implicită: „1.234,50 lei” (separator de mii „.”, zecimal „,”)
//         — și pentru apelurile vechi, fără limbă. Mutația care pică: revenirea
//         la `amount.toFixed(d)` (dă „1234.50 lei”).
//   M2F2  cele 7 limbi ale meniului dau separatorii lor (en „12,345.50”,
//         fr/hu cu spațiu neîntrerupt, it/es/de „12.345,50”); simbolul rămâne
//         al MONEDEI, în poziția ei (sufix „lei”/„€”, prefix „$”/„£”).
//         Control POZITIV: engleza diferă de română pe aceeași sumă. Mutația
//         care pică: o etichetă fixă „ro-RO” în `guestNumberLocale`.
//   M2F3  rotunjirea e ZECIMALĂ, jumătatea în sus — paritate cu
//         `parseDecimalCents` (1,005 → 101 cenți) și cu `numeric(…,2)`:
//         1,005 → „1,01”, 2,675 → „2,68”. `toFixed(2)` dădea „1.00”/„2.67”.
//   M2F4  negative: „-1.234,50 lei”; o sumă care se rotunjește la zero NU poartă
//         semn („0,00 lei”, nu „-0,00 lei”); delta are semnul ei („−5,00 lei”).
//   M2F5  sumă nevalidă (NaN, Infinity, null/undefined din DB) → „—”, nu
//         „NaN lei”. Mutația care pică: garda `isAmount` scoasă.
//   M2F6  `splitPrice` (cardurile): întregul grupat + fracția cu separatorul
//         limbii; lipite dau exact `fmtAmount`; HUF fără fracție; 19,999…96
//         nu cade pe 19. Mutația care pică: fracția lipită cu „.” fix.
//   M2F7  limbă necunoscută → forma engleză (ca textele, `T()`); lipsă → română.
import { describe, it, expect } from 'vitest'
import {
  fmtAmount,
  fmtPrice,
  fmtPriceDelta,
  guestNumberLocale,
  resolveMenuCurrency,
  currencyLabel,
  currencyDecimals,
  splitPrice,
} from '../currency'
import { parseDecimalCents } from '../decimal'

const NBSP = ' '
const NNBSP = ' '

describe('fmtPrice — afișarea prețului în meniul client', () => {
  it('M2F1 româna e implicită: „1.234,50 lei” (și pentru apelurile fără limbă)', () => {
    expect(fmtPrice(12.5)).toBe('12,50 lei')
    expect(fmtPrice(1234.5)).toBe('1.234,50 lei')
    expect(fmtPrice(1234.5, 'RON')).toBe('1.234,50 lei')
    expect(fmtPrice(1234.5, 'RON', 'ro')).toBe('1.234,50 lei')
    expect(fmtPrice(1234567.891, 'RON', 'ro')).toBe('1.234.567,89 lei')
  })

  it('EUR/BGN/MDL — sufix cu 2 zecimale', () => {
    expect(fmtPrice(12.5, 'EUR')).toBe('12,50 €')
    expect(fmtPrice(9, 'BGN')).toBe('9,00 лв')
    expect(fmtPrice(45, 'MDL')).toBe('45,00 lei')
  })

  it('HUF se afișează întreg (uzanța pieței maghiare)', () => {
    expect(fmtPrice(1200, 'HUF')).toBe('1.200 Ft')
    expect(fmtPrice(1200.6, 'HUF')).toBe('1.201 Ft')
    expect(fmtPrice(1200, 'HUF', 'hu')).toBe('1200 Ft')
    expect(fmtPrice(12345, 'HUF', 'hu')).toBe(`12${NBSP}345 Ft`)
  })

  it('USD/GBP — simbol prefixat', () => {
    expect(fmtPrice(9.99, 'USD')).toBe('$9,99')
    expect(fmtPrice(9.99, 'GBP', 'en')).toBe('£9.99')
    expect(fmtPrice(1234.5, 'USD', 'en')).toBe('$1,234.50')
  })

  it('M2F2 separatorii celor 7 limbi; simbolul rămâne al monedei', () => {
    const cases: Array<[string, string]> = [
      ['ro', '12.345,50'],
      ['en', '12,345.50'],
      ['de', '12.345,50'],
      ['fr', `12${NNBSP}345,50`],
      ['it', '12.345,50'],
      ['hu', `12${NBSP}345,50`],
      ['es', '12.345,50'],
    ]
    for (const [lang, num] of cases) {
      expect(fmtPrice(12345.5, 'RON', lang), lang).toBe(`${num} lei`)
      expect(fmtPrice(12345.5, 'EUR', lang), lang).toBe(`${num} €`)
      expect(fmtAmount(12345.5, 'RON', lang), lang).toBe(num)
    }
    // Control pozitiv: aceeași sumă, două forme diferite.
    expect(fmtPrice(1234.5, 'RON', 'en')).toBe('1,234.50 lei')
    expect(fmtPrice(1234.5, 'RON', 'en')).not.toBe(fmtPrice(1234.5, 'RON', 'ro'))
    // it/es/hu nu grupează sub 10.000 (regula CLDR „minimumGroupingDigits”).
    expect(fmtPrice(1234.5, 'RON', 'es')).toBe('1234,50 lei')
  })

  it('M2F3 rotunjirea zecimală cu jumătatea în sus = parseDecimalCents', () => {
    expect(fmtPrice(1.005)).toBe('1,01 lei')
    expect(fmtPrice(2.675, 'RON', 'en')).toBe('2.68 lei')
    expect(fmtPrice(0.125)).toBe('0,13 lei')
    // Paritate cu calea de bani a câmpurilor (cenți întregi, ca Postgres).
    expect(parseDecimalCents('1.005')).toBe(101)
    expect(parseDecimalCents('2.675')).toBe(268)
    // Controlul: `toFixed` (forma veche) rotunjea binar, în jos.
    expect((1.005).toFixed(2)).toBe('1.00')
  })

  it('M2F4 negative fără „-0,00”; delta cu semn', () => {
    expect(fmtPrice(-1234.5)).toBe('-1.234,50 lei')
    expect(fmtPrice(-1.005)).toBe('-1,01 lei')
    expect(fmtPrice(-0.001)).toBe('0,00 lei')
    expect(fmtPrice(-0)).toBe('0,00 lei')
    expect(fmtPriceDelta(3)).toBe('+3,00 lei')
    expect(fmtPriceDelta(-5)).toBe('−5,00 lei')
    expect(fmtPriceDelta(-5, 'RON', 'en')).toBe('−5.00 lei')
  })

  it('M2F5 sumă nevalidă → „—”', () => {
    expect(fmtPrice(Number.NaN)).toBe('—')
    expect(fmtPrice(Number.POSITIVE_INFINITY)).toBe('—')
    expect(fmtAmount(Number.NaN)).toBe('—')
    // Valorile din DB pot sosi null — tipul nu le exclude la runtime.
    expect(fmtPrice(null as unknown as number)).toBe('—')
    expect(fmtPrice(undefined as unknown as number)).toBe('—')
    expect(splitPrice(Number.NaN)).toEqual({ whole: '—', fraction: '' })
  })

  it('M2F6 splitPrice pentru carduri', () => {
    expect(splitPrice(1234.5)).toEqual({ whole: '1.234', fraction: ',50' })
    expect(splitPrice(1234.5, 'RON', 'en')).toEqual({ whole: '1,234', fraction: '.50' })
    expect(splitPrice(12345.5, 'EUR', 'fr')).toEqual({ whole: `12${NNBSP}345`, fraction: ',50' })
    expect(splitPrice(1200.6, 'HUF', 'hu')).toEqual({ whole: '1201', fraction: '' })
    expect(splitPrice(19.999999999999996)).toEqual({ whole: '20', fraction: ',00' })
    for (const lang of ['ro', 'en', 'de', 'fr', 'it', 'hu', 'es']) {
      const s = splitPrice(98765.43, 'RON', lang)
      expect(s.whole + s.fraction, lang).toBe(fmtAmount(98765.43, 'RON', lang))
    }
  })

  it('M2F7 eticheta de format a limbii meniului', () => {
    expect(guestNumberLocale(undefined)).toBe('ro-RO')
    expect(guestNumberLocale('')).toBe('ro-RO')
    expect(guestNumberLocale('hu')).toBe('hu-HU')
    expect(guestNumberLocale('EN')).toBe('en-GB')
    expect(guestNumberLocale('pl')).toBe('en-GB')
    expect(fmtPrice(1234.5, 'RON', 'pl')).toBe('1,234.50 lei')
  })
})

describe('resolveMenuCurrency — coerce fail-safe din DB', () => {
  it('valorile suportate trec, orice altceva cade pe RON', () => {
    expect(resolveMenuCurrency('EUR')).toBe('EUR')
    expect(resolveMenuCurrency('RON')).toBe('RON')
    expect(resolveMenuCurrency('XYZ')).toBe('RON')
    expect(resolveMenuCurrency(null)).toBe('RON')
    expect(resolveMenuCurrency(undefined)).toBe('RON')
    expect(resolveMenuCurrency(42)).toBe('RON')
  })
})

describe('currencyLabel / currencyDecimals — layout-ul split din carduri', () => {
  it('eticheta e simbolul monedei (mereu sufix în carduri)', () => {
    expect(currencyLabel()).toBe('lei')
    expect(currencyLabel('EUR')).toBe('€')
    expect(currencyLabel('USD')).toBe('$')
  })

  it('zecimalele urmează moneda (HUF fără fracție)', () => {
    expect(currencyDecimals('RON')).toBe(2)
    expect(currencyDecimals('HUF')).toBe(0)
  })
})

// Formatele personalului (lotul L0b).
//   SF1  în română: BYTE-identic cu helperii de azi (fmtPrice, formatTimeInZone).
//   SF2  altă limbă: forma limbii, moneda și fusul RESTAURANTULUI.
//   SF3  eticheta: limbă + țară când Intl o știe (en-US → 12h), altfel europeană.
//   SF4  intrări invalide → '' (randare), monedă necunoscută → RON.
//   M2F8 banii personalului (lotul M2): separatorii LIMBII, simbolul MONEDEI în
//        poziția ei (o sumă în lei rămâne „… lei” și în engleză, nu „RON 12.50”),
//        `whole` fără zecimale, `amount` fără simbol (șabloanele „{amount} lei”),
//        sumă nevalidă → „—”. Control pozitiv: româna și engleza diferă pe
//        aceeași sumă. Mutația care pică: `money` legat de „ro-RO” fix, sau
//        revenirea la `Intl` cu `style: 'currency'` (dă „RON 1,234.50”).
//   M2F9 `amount` cu `whole` (gradațiile axei de venit din Statistici): fără
//        zecimale și fără simbol, cu separatorul de mii al limbii — „1.500” /
//        „1,500”. Control pozitiv: fără opțiune rămân zecimalele monedei.
//        Mutația care pică: opțiunea ignorată (dă „1.500,00”).
import { describe, it, expect } from 'vitest'
import { makeFormatters, staffLocale } from '../format'
import { fmtPrice } from '../../lib/currency'
import { formatTimeInZone } from '../../lib/dates'

const ISO = '2026-09-04T21:30:00Z' // 00:30 pe 5 sept la București (EEST)

describe('format', () => {
  it('SF1 română = helperii de azi', () => {
    const f = makeFormatters('ro')
    expect(f.money(12.5)).toBe(fmtPrice(12.5))
    expect(f.money(1200, 'HUF')).toBe(fmtPrice(1200, 'HUF'))
    expect(f.time(ISO)).toBe(formatTimeInZone(ISO))
    expect(f.time(ISO)).toBe('00:30')
    expect(f.date(ISO)).toBe('05.09.2026')
  })

  it('SF2 franceză: forma limbii, moneda și fusul localului', () => {
    const f = makeFormatters('fr')
    expect(f.money(12.5, 'EUR')).toMatch(/^12,50\s€$/)
    expect(f.time(ISO, 'Europe/Bucharest')).toBe('00:30')
    expect(f.time(ISO, 'Europe/Paris')).toBe('23:30')
    expect(f.date(ISO, 'Europe/Paris')).toBe('04/09/2026')
    expect(makeFormatters('de').money(12.5, 'RON')).toBe('12,50 lei')
  })

  it('SF3 eticheta de formatare', () => {
    expect(staffLocale('en')).toBe('en-GB')
    expect(staffLocale('en', 'us')).toBe('en-US')
    expect(staffLocale('fr', 'CH')).toBe('fr-CH')
    expect(staffLocale('de', '12')).toBe('de-DE')
    // Fără date exacte pentru țară: varianta europeană, NU „en” (formatul american).
    expect(staffLocale('en', 'ZZ')).toBe('en-GB')
    expect(staffLocale('fr', 'ZZ')).toBe('fr-FR')
    expect(makeFormatters('en', 'US').time(ISO, 'Europe/Bucharest')).toMatch(/^12:30\s?AM$/i)
  })

  it('SF4 intrări invalide', () => {
    const f = makeFormatters('en')
    expect(f.time('nu e dată')).toBe('')
    expect(f.date(null)).toBe('')
    expect(f.money(5, 'XYZ')).toBe('5.00 lei')
  })

  it('M2F8 banii personalului: separatorii limbii, simbolul monedei', () => {
    const ro = makeFormatters('ro')
    const en = makeFormatters('en')
    expect(ro.money(1234.5)).toBe('1.234,50 lei')
    expect(en.money(1234.5)).toBe('1,234.50 lei')
    expect(en.money(1234.5)).not.toBe(ro.money(1234.5))
    expect(makeFormatters('de').money(1234.5)).toBe('1.234,50 lei')
    expect(makeFormatters('fr').money(1234.5)).toBe('1\u202F234,50 lei')
    expect(makeFormatters('en', 'US').money(1234.5, 'USD')).toBe('$1,234.50')
    expect(ro.money(1234.5, 'RON', { whole: true })).toBe('1.235 lei')
    expect(en.money(12345, undefined, { whole: true })).toBe('12,345 lei')
    expect(ro.amount(1234.5)).toBe('1.234,50')
    expect(en.amount(1234.5)).toBe('1,234.50')
    expect(ro.amount(1200, 'HUF')).toBe('1.200')
    expect(ro.money(1.005)).toBe('1,01 lei')
    expect(ro.money(null)).toBe('—')
    expect(en.amount(undefined)).toBe('—')
    expect(ro.money(Number.NaN)).toBe('—')
  })

  it('M2F9 amount întreg pentru axele graficelor', () => {
    const ro = makeFormatters('ro')
    const en = makeFormatters('en')
    expect(ro.amount(1500, null, { whole: true })).toBe('1.500')
    expect(en.amount(1500, null, { whole: true })).toBe('1,500')
    expect(ro.amount(1234.5, 'RON', { whole: true })).toBe('1.235')
    expect(ro.amount(1500)).toBe('1.500,00')
    expect(ro.amount(Number.NaN, null, { whole: true })).toBe('—')
  })
})

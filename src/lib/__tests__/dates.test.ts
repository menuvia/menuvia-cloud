// src/lib/__tests__/dates.test.ts
// Granițele de zi în fusul României (lib/dates.ts) — până acum fără niciun test,
// deși ReportsTab, HomeTab, VatReportTab, StocksTab și BridgeTab depind de el.
// Ancora e aceeași ca la mig 269 / OM1: 2026-09-04T21:30Z = 00:30 EEST pe 5 sept.
// DST 2026: ora de vară începe duminică 29 martie la 01:00Z și se termină
// duminică 25 octombrie la 01:00Z (ultimele duminici din lună).
//
// Lotul G2b — variantele GENERICE (fusul ca parametru), DZ1–DZ11:
//   DZ1  `toZonedYMD`/`isoToZonedYMD` pe București = `toRomaniaYMD`/
//        `isoToRomaniaYMD` pe instantele D1–D7 (controlul RO).
//   DZ2  `zonedDayRange(ymd, 'Europe/Bucharest')` = `romaniaDayRange(ymd)` pe
//        TOATE cele 7 cazuri D9, inclusiv zilele de 23 h și 25 h — comutarea
//        ecranelor românești pe varianta generică e byte-identică.
//   DZ3  literale pe zile obișnuite: New York, Auckland, Kolkata (ofset cu
//        jumătate de oră). Mutația care pică: fusul ignorat (ziua Bucureștiului).
//   DZ4  PROPRIETATE pe zile de tranziție (NY 8 mar / 1 nov, Auckland 5 apr /
//        27 sep, America/Havana 8 mar = tranziția LA miezul nopții, 1 nov =
//        miezul nopții de două ori): `from` e în zi, `from − 1 ms` nu, `to` e în
//        zi, `to + 1 ms` = `from`-ul zilei următoare, durata ∈ {23, 24, 25} h.
//        Pe proprietate, nu pe instant literal: independent de versiunea
//        tzdata/ICU. Mutația care pică: `zonedWallToInstant(y, m, d, 0, 0)`
//        într-un pas (Havana: `from` = 7 mar 23:00 local). Include miezul
//        nopții DUBLU la est de UTC (Asia/Amman 29 oct 2021, Atlantic/Azores):
//        un singur eșantion de ofset dădea a DOUA apariție (recenzia #377).
//   DZ4b brute force 14 fusuri × 2021–2027: fiecare zi începe la primul minut.
//   DZ4c anti-vacuitate pe date ISTORICE: Amman 29 oct 2021 = 25 h, 21:00Z.
//        Mutația care pică (DZ4/DZ4b/DZ4c): eșantionul unic de ofset, forma
//        dinainte de recenzie.
//   DZ5  `addDaysYmd` peste lună, an și 29 februarie; șir invalid → neschimbat.
//   DZ6  fus invalid / gol → rezultatul pe București, fără excepție.
//   DZ7  `reportTimeZone`: RO + Londra → București; țară lipsă / restaurant
//        lipsă → București; US + NY → NY; US + fus invalid / lipsă → București.
//        Mutația care pică: regula pe țară scoasă (RO + Londra → Londra).
//   DZ8  `restaurantTimeZone`: RO + Londra → Londra (operaționalul nu se uită
//        la țară); fus lipsă/invalid → București.
//   DZ9  `formatYmd`: „01.11.2026” / „1 Nov 2026”, independent de fusul gazdei
//        (UTC); șir care nu e o dată → ''.
//   DZ10 STRUCTURAL (tiparul D11 — un test „pe alt fus de gazdă” e vacuu în
//        vitest): `formatYmd` formatează cu `timeZone: 'UTC'` din `Date.UTC(`,
//        fără `new Date(ymd`; `zonedDayStartMs` NU e un singur apel
//        `zonedWallToInstant`.
//   DZ11 `lastDaysStartYmd`: „ultimele N zile” = N date, inclusiv azi.
//
// Citirea rapidă (`readNumericParts`, perf dec 2026) are DOUĂ căderi pe
// `formatToParts` pe care niciun formatter real din fișier nu le atinge (toate
// sunt en-US cu cifre latine), deci fără un formatter FALS erau cod netestat:
//   DZ12 forma învățată e validă, dar șirul lui `format` la CITIRE nu se
//        potrivește (literal schimbat, o rulare de cifre în plus, una lipsă,
//        ACELEAȘI literale cu o rulare mai puțin — singurul caz pe care doar
//        garda `runs.length === shape.order.length` îl prinde) →
//        rezultatul = valorile din `formatToParts` (primul câmp câștigă, ca
//        vechiul `parts.find`). Mutațiile care pică: căderea care ia ULTIMUL
//        câmp de un tip, verificarea literalelor scoasă (calea rapidă acceptă un
//        șir străin — prins pe numărul de apeluri `formatToParts`).
//   DZ12c control pozitiv: același formatter fals, cinstit → calea rapidă
//        (`formatToParts` doar o dată, la învățare). Fără el, DZ12 ar trece și
//        dacă stub-ul ar forța mereu căderea.
//   DZ13 sonda RESPINGE forma → fiecare citire trece pe `formatToParts`, iar
//        respingerea se memoizează (`format` chemat O SINGURĂ dată, la sondă).
//        Mutațiile care pică: căderea pe ultimul câmp, respingerea nememoizată,
//        sonda mereu acceptată.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, it, expect } from 'vitest'
import {
  addDaysYmd,
  formatYmd,
  isoToRomaniaYMD,
  isoToZonedYMD,
  lastDaysStartYmd,
  readNumericParts,
  reportTimeZone,
  restaurantTimeZone,
  romaniaDayBoundaryISO,
  romaniaDayRange,
  toRomaniaYMD,
  toZonedYMD,
  zonedDayRange,
  zonedDayStartMs,
} from '../dates'

const ymd = (iso: string) => toRomaniaYMD(new Date(iso))

describe('toRomaniaYMD', () => {
  it('D1 21:30Z pe 4 sept e 5 sept în România — prefixul UTC ar spune 4', () => {
    const iso = '2026-09-04T21:30:00Z'
    expect(ymd(iso)).toBe('2026-09-05')
    expect(iso.slice(0, 10)).toBe('2026-09-04') // defectul, consemnat
  })
  it('D2 vara (UTC+3): miezul nopții e la 21:00Z', () => {
    expect(ymd('2026-09-04T20:59:59.999Z')).toBe('2026-09-04')
    expect(ymd('2026-09-04T21:00:00.000Z')).toBe('2026-09-05')
  })
  it('D3 iarna (UTC+2): miezul nopții e la 22:00Z', () => {
    expect(ymd('2026-01-15T21:59:59.999Z')).toBe('2026-01-15')
    expect(ymd('2026-01-15T22:00:00.000Z')).toBe('2026-01-16')
  })
  it('D4 începutul orei de vară (29 martie 2026)', () => {
    expect(ymd('2026-03-28T21:59:59Z')).toBe('2026-03-28') // încă EET
    expect(ymd('2026-03-28T22:00:00Z')).toBe('2026-03-29')
    expect(ymd('2026-03-29T20:59:59Z')).toBe('2026-03-29') // deja EEST
    expect(ymd('2026-03-29T21:00:00Z')).toBe('2026-03-30')
  })
  it('D5 sfârșitul orei de vară (25 octombrie 2026)', () => {
    expect(ymd('2026-10-24T20:59:59Z')).toBe('2026-10-24') // încă EEST
    expect(ymd('2026-10-24T21:00:00Z')).toBe('2026-10-25')
    // seara lui 25 e deja EET: 21:30Z = 23:30, tot 25 — un +03:00 fix l-ar muta pe 26
    expect(ymd('2026-10-25T21:30:00Z')).toBe('2026-10-25')
    expect(ymd('2026-10-25T21:59:59Z')).toBe('2026-10-25')
    expect(ymd('2026-10-25T22:00:00Z')).toBe('2026-10-26')
  })
  it('D6 trecerea dintre ani', () => {
    expect(ymd('2026-12-31T21:59:59Z')).toBe('2026-12-31')
    expect(ymd('2026-12-31T22:30:00Z')).toBe('2027-01-01')
  })
})

describe('isoToRomaniaYMD', () => {
  it('D7 formatul PostgREST (+00:00), Z și microsecundele dau aceeași zi', () => {
    expect(isoToRomaniaYMD('2026-09-04T21:30:00+00:00')).toBe('2026-09-05')
    expect(isoToRomaniaYMD('2026-09-04T21:30:00Z')).toBe('2026-09-05')
    expect(isoToRomaniaYMD('2026-09-04T21:30:00.123456+00:00')).toBe('2026-09-05')
  })
  it('D8 un șir neparsabil dă null, nu aruncă (apelantul e o randare)', () => {
    expect(isoToRomaniaYMD('nu-e-o-data')).toBeNull()
    expect(isoToRomaniaYMD('')).toBeNull()
  })
})

const D9_CASES: [string, string, string, number][] = [
  ['2026-09-05', '2026-09-04T21:00:00.000Z', '2026-09-05T20:59:59.999Z', 24],
  ['2026-01-16', '2026-01-15T22:00:00.000Z', '2026-01-16T21:59:59.999Z', 24],
  ['2026-03-29', '2026-03-28T22:00:00.000Z', '2026-03-29T20:59:59.999Z', 23],
  ['2026-10-25', '2026-10-24T21:00:00.000Z', '2026-10-25T21:59:59.999Z', 25],
  // zilele de DUPĂ tranziții + DST 2027 (ultima duminică din martie = 28)
  ['2026-03-30', '2026-03-29T21:00:00.000Z', '2026-03-30T20:59:59.999Z', 24],
  ['2026-10-26', '2026-10-25T22:00:00.000Z', '2026-10-26T21:59:59.999Z', 24],
  ['2027-03-28', '2027-03-27T22:00:00.000Z', '2027-03-28T20:59:59.999Z', 23],
]

describe('romaniaDayBoundaryISO', () => {
  // Helperul NU mai trece prin fusul GAZDEI (recenzie CodeRabbit pe #276):
  // varianta cu `new Date(toLocaleString(...))` dădea pe Europe/London
  // 29 mar → 23:00Z și 25 oct → 20:00Z. Un test „rulează pe London" nu se
  // poate scrie aici — schimbarea lui process.env.TZ la runtime NU are efect
  // într-un worker thread (verificat), deci ar trece vacuu; de aceea D11 e un
  // clichet STRUCTURAL pe sursă, iar dovada pe 7 fusuri de gazdă e în PR.
  it.each(D9_CASES)('D9 %s: [%s, %s], %i ore', (day, start, end, hours) => {
    expect(romaniaDayBoundaryISO(day, false)).toBe(start)
    expect(romaniaDayBoundaryISO(day, true)).toBe(end)
    expect(Date.parse(end) - Date.parse(start) + 1).toBe(hours * 3_600_000)
  })
  it.each(D9_CASES)('D10 %s: granițele cad pe aceeași zi, 1 ms în afară pe zilele vecine', (day, start, end) => {
    expect(isoToRomaniaYMD(start)).toBe(day)
    expect(isoToRomaniaYMD(end)).toBe(day)
    expect(isoToRomaniaYMD(new Date(Date.parse(start) - 1).toISOString())).not.toBe(day)
    expect(isoToRomaniaYMD(new Date(Date.parse(end) + 1).toISOString())).not.toBe(day)
  })
  it('D11 granițele nu se calculează prin fusul gazdei (fără parsare de șir local)', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/lib/dates.ts'), 'utf8')
    const start = src.indexOf('export function romaniaDayBoundaryISO')
    expect(start).toBeGreaterThan(-1)
    const body = src.slice(start, src.indexOf('\n}\n', start))
    expect(body).not.toMatch(/toLocale(String|DateString|TimeString)/)
    expect(body).toMatch(/bucharestOffsetMs\(/)
  })
})

describe('romaniaDayRange', () => {
  it('D12 vara (UTC+3): ziua 4 sept = [3 sept 21:00Z, 4 sept 20:59:59.999Z]', () => {
    expect(romaniaDayRange('2026-09-04')).toEqual({
      from: '2026-09-03T21:00:00.000Z',
      to: '2026-09-04T20:59:59.999Z',
    })
  })
  it('D13 iarna (UTC+2) și zilele cu schimbarea orei (23 h / 25 h) au capete corecte', () => {
    expect(romaniaDayRange('2026-01-15')).toEqual({
      from: '2026-01-14T22:00:00.000Z',
      to: '2026-01-15T21:59:59.999Z',
    })
    // 29 martie: ziua are 23 de ore (EET → EEST la 01:00Z)
    expect(romaniaDayRange('2026-03-29')).toEqual({
      from: '2026-03-28T22:00:00.000Z',
      to: '2026-03-29T20:59:59.999Z',
    })
    // 25 octombrie: ziua are 25 de ore (EEST → EET la 01:00Z)
    expect(romaniaDayRange('2026-10-25')).toEqual({
      from: '2026-10-24T21:00:00.000Z',
      to: '2026-10-25T21:59:59.999Z',
    })
  })
  it('D14 zile consecutive nu se suprapun și nu lasă gol (to + 1 ms = from-ul zilei următoare)', () => {
    const a = romaniaDayRange('2026-09-04')
    const b = romaniaDayRange('2026-09-05')
    expect(Date.parse(a.to) + 1).toBe(Date.parse(b.from))
  })
})

// ─────────────────────────────────────────────────────────────
// Lotul G2b — variantele generice (fusul ca parametru)
// ─────────────────────────────────────────────────────────────
const BUC = 'Europe/Bucharest'

describe('ziua într-un fus arbitrar', () => {
  it('DZ1 pe București = variantele românești (D1–D7)', () => {
    const instants = [
      '2026-09-04T21:30:00Z', '2026-09-04T20:59:59.999Z', '2026-09-04T21:00:00.000Z',
      '2026-01-15T21:59:59.999Z', '2026-01-15T22:00:00.000Z', '2026-03-28T21:59:59Z',
      '2026-03-28T22:00:00Z', '2026-03-29T20:59:59Z', '2026-03-29T21:00:00Z',
      '2026-10-24T20:59:59Z', '2026-10-24T21:00:00Z', '2026-10-25T21:30:00Z',
      '2026-10-25T22:00:00Z', '2026-12-31T21:59:59Z', '2026-12-31T22:30:00Z',
      '2026-09-04T21:30:00+00:00', '2026-09-04T21:30:00.123456+00:00',
    ]
    for (const iso of instants) {
      expect(toZonedYMD(new Date(iso), BUC), iso).toBe(toRomaniaYMD(new Date(iso)))
      expect(isoToZonedYMD(iso, BUC), iso).toBe(isoToRomaniaYMD(iso))
    }
    expect(isoToZonedYMD('nu-e-o-data', BUC)).toBeNull()
  })

  it.each(D9_CASES)('DZ2 %s: zonedDayRange pe București = romaniaDayRange', (day) => {
    expect(zonedDayRange(day, BUC)).toEqual(romaniaDayRange(day))
  })

  it('DZ3 zile obișnuite în alte fusuri (literale)', () => {
    expect(zonedDayRange('2026-11-12', 'America/New_York')).toEqual({
      from: '2026-11-12T05:00:00.000Z',
      to: '2026-11-13T04:59:59.999Z',
    })
    expect(zonedDayRange('2026-11-13', 'Pacific/Auckland')).toEqual({
      from: '2026-11-12T11:00:00.000Z',
      to: '2026-11-13T10:59:59.999Z',
    })
    expect(zonedDayRange('2026-11-13', 'Asia/Kolkata')).toEqual({
      from: '2026-11-12T18:30:00.000Z',
      to: '2026-11-13T18:29:59.999Z',
    })
    // Instantul convertit, nu prefixul: 03:30Z pe 13 nov = 22:30 pe 12 la New York.
    expect(isoToZonedYMD('2026-11-13T03:30:00Z', 'America/New_York')).toBe('2026-11-12')
    expect(toZonedYMD(new Date('2026-11-12T11:30:00Z'), 'Pacific/Auckland')).toBe('2026-11-13')
  })

  const transitions: [string, string][] = [
    ['America/New_York', '2026-03-08'],
    ['America/New_York', '2026-11-01'],
    ['Pacific/Auckland', '2026-04-05'],
    ['Pacific/Auckland', '2026-09-27'],
    ['America/Havana', '2026-03-08'],
    ['America/Havana', '2026-11-01'],
    // Miezul nopții DUBLU la EST de UTC (recenzia CodeRabbit pe #377): un singur
    // eșantion de ofset la miezul nopții UTC vede doar ofsetul de DUPĂ tranziție.
    ['Asia/Amman', '2021-10-29'],
    ['Atlantic/Azores', '2026-10-25'],
    ['America/Santiago', '2026-04-05'],
    ['Asia/Beirut', '2026-03-29'],
    [BUC, '2026-03-29'],
    [BUC, '2026-10-25'],
  ]
  it.each(transitions)('DZ4 %s %s: începutul și sfârșitul zilei, pe proprietate', (tz, day) => {
    const { from, to } = zonedDayRange(day, tz)
    const fromMs = Date.parse(from)
    const toMs = Date.parse(to)
    expect(fromMs).toBe(zonedDayStartMs(day, tz))
    expect(isoToZonedYMD(from, tz)).toBe(day)
    expect(isoToZonedYMD(new Date(fromMs - 1).toISOString(), tz)).toBe(addDaysYmd(day, -1))
    expect(isoToZonedYMD(to, tz)).toBe(day)
    expect(toMs + 1).toBe(Date.parse(zonedDayRange(addDaysYmd(day, 1), tz).from))
    expect([23, 24, 25].map((h) => h * 3_600_000)).toContain(toMs - fromMs + 1)
  })

  it('DZ4b brute force: fiecare zi 2021–2027 începe la PRIMUL ei minut, pe 14 fusuri', () => {
    const zones = [
      'America/Havana', 'Atlantic/Azores', 'Asia/Amman', 'America/Santiago', 'Asia/Beirut',
      'Africa/Cairo', 'Asia/Tehran', BUC, 'Europe/London', 'America/New_York', 'Pacific/Auckland',
      'Asia/Kolkata', 'Australia/Lord_Howe', 'Pacific/Chatham',
    ]
    const bad: string[] = []
    for (const tz of zones) {
      for (let d = '2021-01-01'; d <= '2027-12-31'; d = addDaysYmd(d, 1)) {
        const s = zonedDayStartMs(d, tz)
        if (toZonedYMD(new Date(s), tz) !== d || toZonedYMD(new Date(s - 60_000), tz) !== addDaysYmd(d, -1)) {
          bad.push(`${tz} ${d} ${new Date(s).toISOString()}`)
        }
      }
    }
    expect(bad).toEqual([])
    // Plafon EXPLICIT, nu implicitul de 5 s: bucla face ~250.000 de citiri Intl
    // (35.784 de zile × 7) și e grea prin construcție. Înainte de citirea rapidă
    // din dates.ts (dec 2026) rula 1,4–3,5 s în CI și 5,2 s pe un runner
    // aglomerat (#422, TestTimeoutError); local 1,41 s → 0,85 s după. Plafonul
    // absoarbe zgomotul runner-ului; o regresie de un ordin de mărime tot îl depășește.
  }, 15_000)

  it('DZ4c anti-vacuitate: Amman 29 oct 2021 are miezul nopții DUBLU (ziua de 25 h)', () => {
    // Date ISTORICE (nu se mai schimbă între versiunile tzdata/ICU): 00:00 +03 →
    // 01:00 +03 → înapoi la 00:00 +02. Fără ziua dublă, DZ4b n-ar mai exersa
    // ramura; varianta cu un singur eșantion dădea a DOUA apariție (22:00Z, 24 h).
    const { from, to } = zonedDayRange('2021-10-29', 'Asia/Amman')
    expect(from).toBe('2021-10-28T21:00:00.000Z')
    expect(Date.parse(to) - Date.parse(from) + 1).toBe(25 * 3_600_000)
  })

  it('DZ5 addDaysYmd pe șir: lună, an, 29 februarie, invalid', () => {
    expect(addDaysYmd('2026-01-31', 1)).toBe('2026-02-01')
    expect(addDaysYmd('2026-03-01', -1)).toBe('2026-02-28')
    expect(addDaysYmd('2028-03-01', -1)).toBe('2028-02-29')
    expect(addDaysYmd('2026-12-31', 1)).toBe('2027-01-01')
    expect(addDaysYmd('2026-11-15', -29)).toBe('2026-10-17')
    expect(addDaysYmd('nu-e-data', 1)).toBe('nu-e-data')
  })

  it('DZ6 fus invalid sau gol → București, fără excepție', () => {
    const iso = '2026-09-04T21:30:00Z'
    for (const tz of ['Mars/Olympus', '', 'Not/Zone']) {
      expect(toZonedYMD(new Date(iso), tz), tz).toBe('2026-09-05')
      expect(isoToZonedYMD(iso, tz), tz).toBe('2026-09-05')
      expect(zonedDayRange('2026-09-05', tz), tz).toEqual(romaniaDayRange('2026-09-05'))
    }
  })
})

describe('cele două reguli de fus', () => {
  it('DZ7 reportTimeZone: România (sau țara necunoscută) → București, altfel fusul', () => {
    expect(reportTimeZone({ country: 'RO', timezone: 'Europe/London' })).toBe(BUC)
    expect(reportTimeZone({ country: 'RO', timezone: BUC })).toBe(BUC)
    expect(reportTimeZone({ country: null, timezone: 'America/New_York' })).toBe(BUC)
    expect(reportTimeZone({ timezone: 'America/New_York' })).toBe(BUC)
    expect(reportTimeZone(null)).toBe(BUC)
    expect(reportTimeZone(undefined)).toBe(BUC)
    expect(reportTimeZone({ country: 'US', timezone: 'America/New_York' })).toBe('America/New_York')
    expect(reportTimeZone({ country: 'US', timezone: 'Mars/Olympus' })).toBe(BUC)
    expect(reportTimeZone({ country: 'US', timezone: null })).toBe(BUC)
  })

  it('DZ8 restaurantTimeZone: fusul localului, oricare ar fi țara', () => {
    expect(restaurantTimeZone({ country: 'RO', timezone: 'Europe/London' })).toBe('Europe/London')
    expect(restaurantTimeZone({ country: 'US', timezone: 'America/New_York' })).toBe('America/New_York')
    expect(restaurantTimeZone({ country: 'US', timezone: 'Mars/Olympus' })).toBe(BUC)
    expect(restaurantTimeZone({ timezone: null })).toBe(BUC)
    expect(restaurantTimeZone(null)).toBe(BUC)
  })
})

describe('formatYmd', () => {
  it('DZ9 o dată fără oră se formatează ca dată, nu ca instant', () => {
    expect(formatYmd('2026-11-01', 'ro-RO', { day: '2-digit', month: '2-digit', year: 'numeric' })).toBe('01.11.2026')
    expect(formatYmd('2026-11-01', 'en-GB', { day: '2-digit', month: 'short', year: 'numeric' })).toBe('01 Nov 2026')
    expect(formatYmd('2026-03-02', 'ro-RO', { day: '2-digit', month: '2-digit' })).toBe('02.03')
    expect(formatYmd('2026-11-01T12:00:00Z', 'ro-RO', { day: '2-digit' })).toBe('')
    expect(formatYmd('', 'ro-RO', { day: '2-digit' })).toBe('')
  })

  it('DZ10 structural: fără fusul gazdei; începutul zilei nu e un pas de zonedWallToInstant', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/lib/dates.ts'), 'utf8')
    const body = (name: string): string => {
      const start = src.indexOf(`export function ${name}(`)
      expect(start, name).toBeGreaterThan(-1)
      return src.slice(start, src.indexOf('\n}\n', start))
    }
    const fmt = body('formatYmd')
    expect(fmt).toContain("timeZone: 'UTC'")
    expect(fmt).toContain('Date.UTC(')
    expect(fmt).not.toMatch(/new Date\(ymd/)
    expect(fmt).not.toMatch(/toLocale(String|DateString|TimeString)/)
    const start = body('zonedDayStartMs')
    expect(start).not.toMatch(/zonedWallToInstant\(/)
    // ofseturi de o parte și de alta a tranziției + minutul dinainte în ziua precedentă
    expect(start).toMatch(/guess - DAY_MS/)
    expect(start).toMatch(/guess \+ DAY_MS/)
    expect(start).toMatch(/c - 60_000/)
  })
})

describe('lastDaysStartYmd', () => {
  it('DZ11 „ultimele N zile” = N date calendaristice, inclusiv azi', () => {
    // Recenzia CodeRabbit pe #377: `addDaysYmd(azi, -days)` cu `gte` inclusiv
    // număra N+1 zile (AnalyticsTab). Mutația care pică: `-days` în loc de `1 - days`.
    expect(lastDaysStartYmd('2026-11-15', 7)).toBe('2026-11-09')
    expect(lastDaysStartYmd('2026-11-15', 30)).toBe('2026-10-17')
    expect(lastDaysStartYmd('2026-11-15', 90)).toBe('2026-08-18')
    expect(lastDaysStartYmd('2026-11-15', 1)).toBe('2026-11-15')
    expect(lastDaysStartYmd('2026-11-15', 0)).toBe('2026-11-15')
    expect(lastDaysStartYmd('2026-03-01', 2)).toBe('2026-02-28')
  })
})

describe('readNumericParts — căderea pe formatToParts (DZ12–DZ13)', () => {
  // Formatter REAL ca sursă de adevăr; cel fals doar îi strică `format`.
  const REAL = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Kolkata',
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
  // 21:30:07Z = 03:00:07 IST pe 5 septembrie (+05:30).
  const TARGET = new Date('2026-09-04T21:30:07Z')
  const EXPECTED = { year: 2026, month: 9, day: 5, hour: 3, minute: 0, second: 7 }

  // Valorile derivate din `formatToParts` (primul câmp de un tip câștigă).
  const fromParts = (d: Date) => {
    const out: Record<string, number> = {}
    for (const p of REAL.formatToParts(d)) if (p.type !== 'literal' && !(p.type in out)) out[p.type] = Number(p.value)
    return out
  }

  // `formatToParts` la CITIRE întoarce și un câmp `year` DUBLURĂ, la final:
  // vechiul cod citea cu `parts.find` (primul), deci căderea trebuie să ia primul.
  const fake = (format: (d: Date) => string, dupYearAt: (d: Date) => boolean) => {
    const calls = { format: 0, formatToParts: 0 }
    const fmt = {
      format: (d: Date) => {
        calls.format++
        return format(d)
      },
      formatToParts: (d: Date) => {
        calls.formatToParts++
        const parts = REAL.formatToParts(d)
        return dupYearAt(d) ? [...parts, { type: 'year' as const, value: '1999' }] : parts
      },
    }
    return { fmt: fmt as unknown as Intl.DateTimeFormat, calls }
  }
  const isTarget = (d: Date) => d.getTime() === TARGET.getTime()

  it('anti-vacuitate: valorile așteptate sunt chiar cele din formatToParts', () => {
    expect(fromParts(TARGET)).toEqual(EXPECTED)
  })

  // Mută primul literal dintre câmpuri DUPĂ a doua rulare de cifre: concatenarea
  // literalelor rămâne identică, dar primele două rulări se lipesc într-una
  // („09/05/2026, 03:00:07” → „0905/2026/, 03:00:07”). Derivat din ieșirea
  // reală a lui `format`, nu dintr-un șir ICU fixat. Doar garda pe NUMĂRUL de
  // rulări îl prinde — verificarea literalelor trece.
  const mergeFirstRuns = (s: string) => s.replace(/^(\D*)(\d+)(\D+)(\d+)/, '$1$2$4$3')

  const SPOILS: [string, (s: string) => string][] = [
    ['literal schimbat', (s) => `${s} AD`],
    ['o rulare de cifre în plus', (s) => `${s} (1)`],
    ['o rulare de cifre lipsă', (s) => s.replace(/:\d+$/, '')],
    ['aceleași literale, o rulare mai puțin', mergeFirstRuns],
  ]
  it('anti-vacuitate: spoil-ul ține literalele și pierde exact o rulare', () => {
    const s = REAL.format(TARGET)
    const t = mergeFirstRuns(s)
    expect(t.replace(/\d+/g, '')).toBe(s.replace(/\d+/g, ''))
    expect((t.match(/\d+/g) ?? []).length).toBe((s.match(/\d+/g) ?? []).length - 1)
  })
  it.each(SPOILS)('DZ12 forma validă, dar șirul la citire nu se potrivește (%s) → formatToParts', (_n, spoil) => {
    const { fmt, calls } = fake((d) => (isTarget(d) ? spoil(REAL.format(d)) : REAL.format(d)), isTarget)
    expect(readNumericParts(fmt, TARGET)).toEqual(EXPECTED)
    // Sonda (o dată fiecare) + citirea: `format` încercat, apoi căderea.
    expect(calls.format).toBe(2)
    expect(calls.formatToParts).toBe(2)
  })

  it('DZ12c control pozitiv: formatter fals cinstit → calea rapidă', () => {
    const { fmt, calls } = fake((d) => REAL.format(d), isTarget)
    expect(readNumericParts(fmt, TARGET)).toEqual(EXPECTED)
    expect(readNumericParts(fmt, new Date(TARGET.getTime() + 86_400_000))).toEqual({ ...EXPECTED, day: 6 })
    expect(calls.formatToParts).toBe(1) // doar sonda
    expect(calls.format).toBe(3)
  })

  it('DZ13 sonda respinge forma → formatToParts la fiecare citire, respingerea memoizată', () => {
    // O rulare de cifre în plus ÎNCĂ de la sondă: numărul de câmpuri ≠ numărul de rulări.
    const { fmt, calls } = fake((d) => `${REAL.format(d)} 0`, (d) => d.getTime() >= TARGET.getTime())
    const next = new Date(TARGET.getTime() + 3_600_000)
    expect(readNumericParts(fmt, TARGET)).toEqual(EXPECTED)
    expect(readNumericParts(fmt, next)).toEqual(fromParts(next))
    expect(fromParts(next)).toEqual({ ...EXPECTED, hour: 4 })
    expect(calls.format).toBe(1) // doar sonda; forma respinsă nu se mai încearcă
    expect(calls.formatToParts).toBe(3) // sonda + două citiri
  })
})

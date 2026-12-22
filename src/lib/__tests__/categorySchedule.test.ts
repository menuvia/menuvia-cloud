// Programul categoriei pe partea de client (lotul C4b, mig 335).
//
//   C4B-S1  regula PURĂ e oglinda lui `category_schedule_open` (mig 335, CS1):
//           capăt exclusiv, zile ISO, peste miezul nopții pe ziua de SERVICIU.
//           Mutațiile care pică: `now <= until`; wrap pe ziua curentă
//           (`dayAllowed(days, dow)` în ramura de după miezul nopții).
//           Control pozitiv: 07:00 și 10:59 sunt deschise.
//   C4B-S2  fusul LOCALULUI, nu al telefonului: 13:00Z luni = 08:00 la New York
//           (deschis 07–11) și 15:00 la București (închis). Fus lipsă sau
//           respins de Intl → fail-open (categoria rămâne; serverul decide) —
//           modulul NU mai importă `lib/dates` (clichetul ZT8: graful meniului
//           QR), deci nu are fusul implicit. Mutațiile care pică: fusul fix al
//           Bucureștiului în formatter (New York închis); fallback pe fusul
//           DISPOZITIVULUI sau pe București (13:00Z închis pe UTC/București).
//   C4B-S3  `guestVisibleCategories` ascunde DOAR categoriile închise (ordinea
//           păstrată, cele fără program rămân); `visibleActiveCategoryId` cade
//           pe primul tab vizibil. Mutația: filtrul scos (închisa rămâne).
//   C4B-S4  editorul: validarea oglindește CHECK-urile 335 (o singură oră, ore
//           egale, nicio zi) și toate cele 7 zile se scriu ca NULL; rezumatul
//           de zile se compune pe intervale. Mutația: `normalizeScheduleDays`
//           fără regula „7 zile = null” (CHECK-ul acceptă, dar „toate zilele”
//           devine o listă și un program fals pe rândul din listă).
//   C4B-S5  fallback-ul pe straturi (`fetchMenuLayered`, RPC lipsă) citește
//           coloanele de program, deci pagina oaspetelui aplică aceeași regulă;
//           pe o bază FĂRĂ 335 (42703) reîncearcă fără ele și meniul NU se
//           rupe. Mutațiile care pică: selectul vechi (fără coloane — S5a) și
//           fără reîncercare (meniul aruncă — S5b).
//   C4B-S6  refuzul serverului (`category_unavailable`) ajunge la oaspete în
//           limba lui (7 limbi, nu textul românesc brut) și reîncarcă meniul
//           (`isStaleMenuGuestError`). Mutațiile: hint-ul scos din HINT_KEYS
//           (cade pe rezerva generică) / cheia scoasă din STALE_MENU_KEYS.
//           Control: un hint necunoscut NU reîncarcă meniul.
//   C4B-S7  ridicarea se judecă la ORA DE RIDICARE (create_order 335,
//           `coalesce(p_pickup_time, now())`), nu la „acum”: cu o listă de
//           momente (sloturile), categoria e vizibilă dacă e deschisă la măcar
//           unul; `cartLinesClosedAt` numește liniile închise la slotul dat.
//           Mutațiile care pică: doar primul moment (`moments[0]`) / `every`
//           în loc de `some`; produsul fără categorie cunoscută blochează
//           (`c == null ||`). Control pozitiv: o linie deschisă nu e numită.
import { describe, it, expect, vi, beforeEach } from 'vitest'

type QueryResult = { data: unknown; error: { message: string; code?: string } | null }
const h = vi.hoisted(() => {
  const empty = (): QueryResult => ({ data: [], error: null })
  return {
    rpc: vi.fn(),
    selects: [] as Array<{ table: string; cols: string }>,
    // Răspunsul pe `categories`, după coloanele cerute (fiecare test îl setează).
    categoryResult: empty as (cols: string) => QueryResult,
  }
})

vi.mock('../supabase', () => {
  const from = (table: string) => {
    let cols = ''
    const builder: Record<string, unknown> = {}
    builder.select = (c: string) => {
      cols = c
      h.selects.push({ table, cols: c })
      return builder
    }
    builder.eq = () => builder
    builder.in = () => builder
    builder.order = () => builder
    builder.then = (resolve: (v: unknown) => unknown) =>
      Promise.resolve(table === 'categories' ? h.categoryResult(cols) : { data: [], error: null }).then(resolve)
    return builder
  }
  return { supabase: { rpc: h.rpc, from } }
})

import {
  cartLinesClosedAt,
  guestVisibleCategories,
  isCategoryOpenAt,
  normalizeScheduleDays,
  scheduleDayRuns,
  scheduleDraftError,
  scheduleDraftFrom,
  scheduleDraftToFields,
  sameScheduleFields,
  visibleActiveCategoryId,
} from '../categorySchedule'
import { fetchMenuForRestaurant } from '../qr'
import { describeGuestError, guestErrorKey, isStaleMenuGuestError } from '../guestErrors'
import { T } from '../publicMenuStrings'

// Ora de perete în București → instant (decembrie = UTC+2).
const buc = (ymdhm: string) => new Date(`${ymdhm}:00+02:00`)

beforeEach(() => {
  h.rpc.mockReset()
  h.selects = []
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

describe('C4B-S1 regula pură', () => {
  const breakfast = { available_from: '07:00:00', available_until: '11:00:00', available_days: null }
  it('fereastra [07:00, 11:00) — capăt exclusiv', () => {
    expect(isCategoryOpenAt(breakfast, 'Europe/Bucharest', buc('2026-12-07T06:59'))).toBe(false)
    expect(isCategoryOpenAt(breakfast, 'Europe/Bucharest', buc('2026-12-07T07:00'))).toBe(true)
    expect(isCategoryOpenAt(breakfast, 'Europe/Bucharest', buc('2026-12-07T10:59'))).toBe(true)
    expect(isCategoryOpenAt(breakfast, 'Europe/Bucharest', buc('2026-12-07T11:00'))).toBe(false)
  })
  it('zilele ISO (1 = luni) și peste miezul nopții pe ziua de serviciu', () => {
    const mon = { ...breakfast, available_days: [1] }
    expect(isCategoryOpenAt(mon, 'Europe/Bucharest', buc('2026-12-07T08:00'))).toBe(true) // luni
    expect(isCategoryOpenAt(mon, 'Europe/Bucharest', buc('2026-12-06T08:00'))).toBe(false) // duminică
    const friNight = { available_from: '22:00', available_until: '02:00', available_days: [5] }
    expect(isCategoryOpenAt(friNight, 'Europe/Bucharest', buc('2026-12-04T23:00'))).toBe(true) // vineri
    expect(isCategoryOpenAt(friNight, 'Europe/Bucharest', buc('2026-12-05T01:00'))).toBe(true) // sâmbătă = serviciul de vineri
    expect(isCategoryOpenAt(friNight, 'Europe/Bucharest', buc('2026-12-04T01:00'))).toBe(false) // vineri = serviciul de joi
    expect(isCategoryOpenAt(friNight, 'Europe/Bucharest', buc('2026-12-05T03:00'))).toBe(false)
  })
  it('fără program → mereu; doar zile → ziua contează', () => {
    expect(isCategoryOpenAt({}, 'Europe/Bucharest', buc('2026-12-07T03:00'))).toBe(true)
    const weekend = { available_days: [6, 7] }
    expect(isCategoryOpenAt(weekend, 'Europe/Bucharest', buc('2026-12-05T12:00'))).toBe(true)
    expect(isCategoryOpenAt(weekend, 'Europe/Bucharest', buc('2026-12-07T12:00'))).toBe(false)
  })
})

describe('C4B-S2 fusul localului', () => {
  const breakfast = { available_from: '07:00', available_until: '11:00' }
  const at = new Date('2026-12-07T13:00:00Z')
  it('aceeași clipă: deschis la New York (08:00), închis la București (15:00)', () => {
    expect(isCategoryOpenAt(breakfast, 'America/New_York', at)).toBe(true)
    expect(isCategoryOpenAt(breakfast, 'Europe/Bucharest', at)).toBe(false)
  })
  it('fus lipsă sau invalid → fail-open (serverul decide)', () => {
    expect(isCategoryOpenAt(breakfast, 'Mars/Olympus', at)).toBe(true)
    expect(isCategoryOpenAt(breakfast, 'Mars/Olympus', new Date('2026-12-07T23:00:00Z'))).toBe(true)
    expect(isCategoryOpenAt(breakfast, null, at)).toBe(true)
    expect(isCategoryOpenAt(breakfast, '', at)).toBe(true)
  })
})

describe('C4B-S3 ce vede oaspetele', () => {
  const cats = [
    { id: 'mic-dejun', available_from: '07:00', available_until: '11:00' },
    { id: 'pranz', available_from: '11:00', available_until: '16:00' },
    { id: 'bauturi' },
  ]
  it('ascunde doar categoria închisă, în ordine', () => {
    const shown = guestVisibleCategories(cats, 'Europe/Bucharest', buc('2026-12-07T12:00'))
    expect(shown.map((c) => c.id)).toEqual(['pranz', 'bauturi'])
    // Control pozitiv: dimineața micul dejun e acolo.
    expect(guestVisibleCategories(cats, 'Europe/Bucharest', buc('2026-12-07T08:00')).map((c) => c.id)).toEqual([
      'mic-dejun',
      'bauturi',
    ])
  })
  it('tab-ul activ închis cade pe primul vizibil', () => {
    const shown = [{ id: 'pranz' }, { id: 'bauturi' }]
    expect(visibleActiveCategoryId('mic-dejun', shown)).toBe('pranz')
    expect(visibleActiveCategoryId('bauturi', shown)).toBe('bauturi')
    expect(visibleActiveCategoryId(null, [])).toBeNull()
  })
})

describe('C4B-S7 ridicarea: ora de ridicare, nu „acum”', () => {
  const cats = [
    { id: 'mic-dejun', available_from: '07:00', available_until: '11:00' },
    { id: 'pranz', available_from: '11:00', available_until: '16:00' },
    { id: 'bauturi' },
  ]
  const ids = (xs: readonly { id: string }[]) => xs.map((c) => c.id)
  it('vizibilă dacă e deschisă la MĂCAR un slot', () => {
    // 06:30: micul dejun e închis ACUM, dar se poate ridica la 07:30.
    expect(ids(guestVisibleCategories(cats, 'Europe/Bucharest', [buc('2026-12-07T06:50'), buc('2026-12-07T07:30')]))).toEqual([
      'mic-dejun',
      'bauturi',
    ])
    // 10:45 cu 20 de minute pregătire: primul slot e 11:05 → micul dejun dispare, prânzul apare.
    expect(ids(guestVisibleCategories(cats, 'Europe/Bucharest', [buc('2026-12-07T11:05'), buc('2026-12-07T11:20')]))).toEqual([
      'pranz',
      'bauturi',
    ])
    // Ambele ferestre acoperite de sloturi → ambele.
    expect(ids(guestVisibleCategories(cats, 'Europe/Bucharest', [buc('2026-12-07T10:30'), buc('2026-12-07T11:30')]))).toEqual([
      'mic-dejun',
      'pranz',
      'bauturi',
    ])
    // Niciun moment → doar categoriile fără program.
    expect(ids(guestVisibleCategories(cats, 'Europe/Bucharest', []))).toEqual(['bauturi'])
  })
  it('liniile din coș închise la slotul ales', () => {
    const categoryOf = new Map<string, (typeof cats)[number]>([
      ['omleta', cats[0]],
      ['ciorba', cats[1]],
      ['apa', cats[2]],
    ])
    const cart = [{ product_id: 'omleta' }, { product_id: 'ciorba' }, { product_id: 'apa' }, { product_id: 'necunoscut' }]
    const at = (t: string) => cartLinesClosedAt(cart, categoryOf, 'Europe/Bucharest', buc(t)).map((l) => l.product_id)
    expect(at('2026-12-07T10:30')).toEqual(['ciorba'])
    expect(at('2026-12-07T11:30')).toEqual(['omleta'])
    expect(at('2026-12-07T17:00')).toEqual(['omleta', 'ciorba'])
  })
})

describe('C4B-S4 editorul de program', () => {
  it('validarea oglindește CHECK-urile 335', () => {
    const base = { enabled: true, from: '07:00', until: '11:00', days: [1, 2, 3, 4, 5] }
    expect(scheduleDraftError(base)).toBeNull()
    expect(scheduleDraftError({ ...base, until: '' })).toBe('both_times')
    expect(scheduleDraftError({ ...base, until: '07:00' })).toBe('same_time')
    expect(scheduleDraftError({ ...base, days: [] })).toBe('no_days')
    expect(scheduleDraftError({ ...base, enabled: false, days: [] })).toBeNull()
  })
  it('coloanele scrise: toate zilele = NULL, programul oprit = tot NULL', () => {
    expect(scheduleDraftToFields({ enabled: true, from: '07:00', until: '11:00', days: [7, 6, 5, 4, 3, 2, 1] })).toEqual({
      available_from: '07:00',
      available_until: '11:00',
      available_days: null,
    })
    expect(scheduleDraftToFields({ enabled: true, from: '', until: '', days: [5, 1, 1] })).toEqual({
      available_from: null,
      available_until: null,
      available_days: [1, 5],
    })
    expect(scheduleDraftToFields({ enabled: false, from: '07:00', until: '11:00', days: [1] })).toEqual({
      available_from: null,
      available_until: null,
      available_days: null,
    })
    expect(normalizeScheduleDays([1, 2, 3, 4, 5, 6, 7])).toBeNull()
  })
  it('starea inițială din rândul bazei (secunde scoase) și comparația fără secunde', () => {
    const row = { available_from: '07:00:00', available_until: '11:00:00', available_days: [1, 2] }
    expect(scheduleDraftFrom(row)).toEqual({ enabled: true, from: '07:00', until: '11:00', days: [1, 2] })
    expect(scheduleDraftFrom(null)).toEqual({ enabled: false, from: '', until: '', days: [1, 2, 3, 4, 5, 6, 7] })
    expect(sameScheduleFields(scheduleDraftToFields(scheduleDraftFrom(row)), row)).toBe(true)
    expect(sameScheduleFields({ available_from: '08:00', available_until: '11:00' }, row)).toBe(false)
  })
  it('zilele se rezumă pe intervale', () => {
    expect(scheduleDayRuns([1, 2, 3, 4, 5])).toEqual([[1, 5]])
    expect(scheduleDayRuns([6, 7, 1])).toEqual([
      [1, 1],
      [6, 7],
    ])
  })
})

describe('C4B-S5 fallback-ul pe straturi aplică aceeași regulă', () => {
  const RPC_MISSING = { data: null, error: { message: 'Could not find the function', code: 'PGRST202' } }
  it('S5a citește programul, deci pagina poate ascunde categoria închisă', async () => {
    h.rpc.mockResolvedValue(RPC_MISSING)
    h.categoryResult = (cols) => ({
      data: cols.includes('available_from')
        ? [
            { id: 'c1', restaurant_id: 'r1', name: 'Mic dejun', display_order: 0, meta_text: null, translations: null,
              available_from: '07:00:00', available_until: '11:00:00', available_days: null },
            { id: 'c2', restaurant_id: 'r1', name: 'Băuturi', display_order: 1, meta_text: null, translations: null,
              available_from: null, available_until: null, available_days: null },
          ]
        : [],
      error: null,
    })
    const menu = await fetchMenuForRestaurant('r1')
    expect(h.selects.find((s) => s.table === 'categories')?.cols).toMatch(/available_from, available_until, available_days/)
    expect(menu.map((c) => c.id)).toEqual(['c1', 'c2'])
    expect(guestVisibleCategories(menu, 'Europe/Bucharest', buc('2026-12-07T12:00')).map((c) => c.id)).toEqual(['c2'])
  })
  it('S5b pe o bază fără 335 (42703) reîncearcă fără coloane și meniul rămâne', async () => {
    h.rpc.mockResolvedValue(RPC_MISSING)
    h.categoryResult = (cols) =>
      cols.includes('available_from')
        ? { data: null, error: { message: 'column categories.available_from does not exist', code: '42703' } }
        : {
            data: [{ id: 'c1', restaurant_id: 'r1', name: 'Mic dejun', display_order: 0, meta_text: null, translations: null }],
            error: null,
          }
    const menu = await fetchMenuForRestaurant('r1')
    expect(h.selects.filter((s) => s.table === 'categories')).toHaveLength(2)
    expect(menu.map((c) => c.id)).toEqual(['c1'])
    // Fără program → vizibilă (comportamentul de dinainte).
    expect(guestVisibleCategories(menu, 'Europe/Bucharest', buc('2026-12-07T23:00'))).toHaveLength(1)
  })
})

describe('C4B-S6 refuzul serverului, pe înțelesul oaspetelui', () => {
  const err = Object.assign(new Error('Produsul "Omletă" nu se servește la această oră'), {
    hint: 'category_unavailable',
  })
  it('hint → mesaj în limba oaspetelui și reîncărcarea meniului', () => {
    expect(guestErrorKey(err)).toBe('err_category_unavailable')
    for (const lang of ['ro', 'en', 'de', 'fr', 'it', 'hu', 'es']) {
      const text = describeGuestError(lang, err)
      expect(text).toBe(T(lang, 'err_category_unavailable'))
      expect(text).toBeTruthy()
    }
    expect(describeGuestError('en', err)).not.toMatch(/servește/)
    expect(isStaleMenuGuestError(err)).toBe(true)
    // Control: un hint necunoscut nu reîncarcă meniul.
    expect(isStaleMenuGuestError(Object.assign(new Error('x'), { hint: 'ceva_nou' }))).toBe(false)
  })
})

// Numele stărilor pe ecranele personalului — sursa unică (lotul C2f,
// lib/statusLabels.ts + blocul `status_*` din namespace-ul `common`).
// Clichetul structural (nicio copie în alt namespace / în cod) e
// `tests/functions/status-labels-ratchet.test.js` (NR1–NR5); aici, comportamentul.
// (Prefixul NM verificat cu grep în src/, tests/ și e2e/, nefolosit înainte.)
//   NM1  româna: EXACT numele alese — „În pregătire” (ca în Bucătărie și pe
//        butonul „Marchează în pregătire”; cardul spunea „În preparare”) și
//        „Cheamă ospătar” (harta spunea doar „Cheamă”). Mutațiile care pică:
//        `status_order_preparing: 'În preparare'`, `status_table_calling: 'Cheamă'`.
//   NM2  în fiecare limbă: nume ne-goale, distincte în interiorul domeniului
//        (o comandă „Servită” ≠ „Închisă”), iar rezervarea `expired` ≠
//        `cancelled` ≠ `no_show` (decizia D1, mig 289).
//   NM3  harta mesei din editor (`TableStatus`) și „Stadiu mese” folosesc
//        ACELEAȘI nume pentru stările comune (free/occupied/calling).
import { describe, expect, it } from 'vitest'
import { makeTranslator } from '../../i18n/core'
import type { StaffLang } from '../../i18n/langs'
import commonRo from '../../i18n/ns/common/ro'
import commonEn from '../../i18n/ns/common/en'
import commonFr from '../../i18n/ns/common/fr'
import commonDe from '../../i18n/ns/common/de'
import { orderStatusLabel, reservationStatusLabel, tableStateLabel, type TableStateName } from '../statusLabels'
import type { OrderStatus } from '../orders'
import type { ReservationStatus } from '../../hooks/useReservations'

const DICTS = { ro: commonRo, en: commonEn, fr: commonFr, de: commonDe } as const
const tc = (lang: StaffLang) => makeTranslator<typeof commonRo>(DICTS[lang], lang)
const LANGS: StaffLang[] = ['ro', 'en', 'fr', 'de']

const ORDER: OrderStatus[] = ['new', 'confirmed', 'preparing', 'ready', 'served', 'paid', 'cancelled', 'closed']
const TABLE: TableStateName[] = ['free', 'occupied', 'calling', 'reserved', 'ready', 'bill']
const RESV: ReservationStatus[] = ['pending', 'confirmed', 'seated', 'completed', 'cancelled', 'no_show', 'expired']

describe('numele stărilor (sursa unică)', () => {
  it('NM1 româna: numele alese, exact', () => {
    const ro = tc('ro')
    expect(ORDER.map((s) => orderStatusLabel(ro, s))).toEqual([
      'Nou',
      'Confirmat',
      'În pregătire',
      'Gata de servit',
      'Servit',
      'Plătit',
      'Anulat',
      'Închis',
    ])
    expect(TABLE.map((s) => tableStateLabel(ro, s))).toEqual([
      'Liberă',
      'Ocupată',
      'Cheamă ospătar',
      'Rezervată',
      'De servit',
      'Cere nota',
    ])
    expect(RESV.map((s) => reservationStatusLabel(ro, s))).toEqual([
      'În așteptare',
      'Confirmată',
      'La masă',
      'Finalizată',
      'Anulată',
      'No-show',
      'Expirată',
    ])
    // Engleza: același nume pe card și în coloana Bucătăriei de dinainte.
    expect(orderStatusLabel(tc('en'), 'preparing')).toBe('Preparing')
    expect(tableStateLabel(tc('en'), 'calling')).toBe('Calls the waiter')
  })

  it('NM2 în fiecare limbă: ne-goale și distincte în domeniu', () => {
    for (const lang of LANGS) {
      const t = tc(lang)
      for (const labels of [
        ORDER.map((s) => orderStatusLabel(t, s)),
        TABLE.map((s) => tableStateLabel(t, s)),
        RESV.map((s) => reservationStatusLabel(t, s)),
      ]) {
        for (const l of labels) expect(l.trim().length).toBeGreaterThan(0)
        expect(new Set(labels).size).toBe(labels.length)
      }
      const [expired, cancelled, noShow] = (['expired', 'cancelled', 'no_show'] as const).map((s) =>
        reservationStatusLabel(t, s),
      )
      expect(new Set([expired, cancelled, noShow]).size).toBe(3)
    }
  })

  it('NM3 harta din editor și „Stadiu mese” au aceleași nume pe stările comune', () => {
    // O singură funcție pentru ambele ecrane: numele NU poate diverge; testul
    // fixează că și stările hărții (lib/floorPlan `TableStatus`) sunt acoperite.
    const floorStates: TableStateName[] = ['free', 'occupied', 'calling', 'reserved']
    for (const lang of LANGS) {
      const dict: Readonly<Record<string, unknown>> = DICTS[lang]
      for (const s of floorStates) expect(tableStateLabel(tc(lang), s)).toBe(dict[`status_table_${s}`])
    }
  })
})

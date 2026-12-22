// netlify/functions/lib/intlCanary.js
// Canarul de `Intl`: formatează instante FIXE cu exact seturile de opțiuni pe
// care se bazează funcțiile și compară cu rezultatul știut.
//
// De ce există: când datele de limbă sau de fus lipsesc ori diferă, `Intl` nu
// aruncă, ci întoarce alt text. Un cron care nu știe ce oră e nu are voie să
// ghicească: ar șterge conturi (GDPR), ar trimite rapoarte și ar crea draft-uri
// de plată în altă fereastră decât cea scrisă în cod. La nepotrivire apelantul
// NU rulează joburile de timp și întoarce 500 (vezi automation-cron.js).
//
// Pur (nicio citire de ceas, rețea sau mediu), nu aruncă niciodată și e ieftin:
// unsprezece formatări, sub 1 ms, o dată per invocare. (La pornire rece, prima
// formatare încarcă datele ICU, ~10 ms: cost plătit și de vechiul cod.)
'use strict'

const { bucharestClock } = require('./bucharestClock')

// Instant UTC → data, ora și ziua săptămânii (0 = duminică) în România.
const CLOCK_CASES = Object.freeze([
  // Miezul nopții: „00", nu „24" și nici „12"; ziua e deja vineri.
  ['2026-01-15T22:00:00Z', '2026-01-16 00:00 z5'],
  // Vineri seara, ora de vară: fereastra raportului săptămânal. Pe un ceas de
  // 12 ore ar ieși 06.
  ['2026-09-04T15:30:00Z', '2026-09-04 18:30 z5'],
  // Trecerea la ora de vară: 02:59 → 04:00.
  ['2026-03-29T00:59:00Z', '2026-03-29 02:59 z0'],
  ['2026-03-29T01:00:00Z', '2026-03-29 04:00 z0'],
  // Trecerea la ora de iarnă: 03:59 → 03:00.
  ['2026-10-25T00:59:00Z', '2026-10-25 03:59 z0'],
  ['2026-10-25T01:00:00Z', '2026-10-25 03:00 z0'],
  // Anul se schimbă la miezul nopții din România, nu la cel UTC.
  ['2026-12-31T22:00:00Z', '2027-01-01 00:00 z5'],
])

// `sv-SE` → YYYY-MM-DD, în cele două forme folosite în cod: cu câmpuri explicite
// (automation-cron, lib/founderAlert, lib/emailFormat — chei de dedup) și doar
// cu fusul (oblio-generator — data livrării pe factură).
const DAY_OPTION_SETS = Object.freeze([
  Object.freeze({ timeZone: 'Europe/Bucharest', year: 'numeric', month: '2-digit', day: '2-digit' }),
  Object.freeze({ timeZone: 'Europe/Bucharest' }),
])
const DAY_CASES = Object.freeze([
  // 00:30 ora României = încă ziua precedentă în UTC.
  ['2026-09-04T21:30:00Z', '2026-09-05'],
  ['2026-12-31T22:30:00Z', '2027-01-01'],
])

function safely(fn) {
  try {
    return fn()
  } catch (e) {
    return `eroare: ${(e && e.message) || e}`
  }
}

/**
 * @param {{ DateTimeFormat?: typeof Intl.DateTimeFormat }} [opts]
 * @returns {{ ok: boolean, mismatches: Array<{ check: string, instant: string,
 *   expected: string, actual: string }> }}
 */
function intlCanary({ DateTimeFormat = Intl.DateTimeFormat } = {}) {
  const mismatches = []
  const expectEqual = (check, instant, expected, actual) => {
    if (actual !== expected) mismatches.push({ check, instant, expected, actual: String(actual) })
  }

  for (const [instant, expected] of CLOCK_CASES) {
    expectEqual('ceas', instant, expected, safely(() => {
      const c = bucharestClock(new Date(instant), DateTimeFormat)
      return `${c.year}-${c.month}-${String(c.day).padStart(2, '0')} ${c.time} z${c.weekday}`
    }))
  }

  DAY_OPTION_SETS.forEach((options, i) => {
    for (const [instant, expected] of DAY_CASES) {
      expectEqual(`zi${i + 1}`, instant, expected, safely(
        () => new DateTimeFormat('sv-SE', options).format(new Date(instant)),
      ))
    }
  })

  return { ok: mismatches.length === 0, mismatches }
}

module.exports = { intlCanary }

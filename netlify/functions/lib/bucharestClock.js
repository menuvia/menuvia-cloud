// netlify/functions/lib/bucharestClock.js
// Ora, ziua și ziua săptămânii în România, pentru gate-urile de timp din
// automation-cron.js.
//
// De ce există: gate-urile citeau ora și ziua săptămânii dintr-un text
// LOCALIZAT (`ro-RO`, `hour: '2-digit'`, `weekday: 'short'`). Corect pe Node 22,
// dar legat de datele ICU ale runtime-ului: fără româna, `Intl` cade TĂCUT pe
// en-US, unde ceasul e de 12 ore și vineri e „Fri". Atunci fiecare gate pe oră
// s-ar aprinde de două ori pe zi (inclusiv fereastra ștergerilor GDPR, și la
// 15:30), `hour >= 18` n-ar fi niciodată adevărat, iar raportul săptămânal n-ar
// mai pleca niciodată. Fără nicio eroare.
//
// Aici nimic nu depinde de limbă:
//   - ceas de 24 de ore CERUT explicit (`hourCycle: 'h23'`; miezul nopții = 00);
//   - `en-US`, singura limbă prezentă în orice build ICU, iar din ea se citesc
//     doar cifrele, prin formatToParts;
//   - ziua săptămânii calculată din data calendaristică, nu citită din text.
// Că runtime-ul chiar respectă opțiunile se verifică la fiecare rulare prin
// lib/intlCanary.js.
'use strict'

const CLOCK_LOCALE = 'en-US'
const CLOCK_OPTIONS = Object.freeze({
  timeZone: 'Europe/Bucharest',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

// Indexul zilei, ca Date#getUTCDay: 0 = duminică … 5 = vineri.
const FRIDAY = 5

// Prescurtările românești, ca tabelă: exact ce scotea `ro-RO` / `weekday:
// 'short'` pe Node 22. Doar pentru afișare (corpul răspunsului), niciodată
// pentru o decizie.
const RO_WEEKDAYS_SHORT = Object.freeze(['dum.', 'lun.', 'mar.', 'mie.', 'joi', 'vin.', 'sâm.'])

/**
 * @param {Date|number} date
 * @param {typeof Intl.DateTimeFormat} [DateTimeFormat] injectabil pentru canar/teste
 * @returns {{ year: string, month: string, day: number, hour: number,
 *   minute: number, weekday: number, time: string }} `year`/`month` rămân text
 *   („2026", „09") fiindcă se compun în `YYYY-MM-01`; `time` = „HH:MM".
 */
function bucharestClock(date, DateTimeFormat = Intl.DateTimeFormat) {
  const p = {}
  for (const { type, value } of new DateTimeFormat(CLOCK_LOCALE, CLOCK_OPTIONS).formatToParts(date)) {
    p[type] = value
  }
  const day = parseInt(p.day, 10)
  return {
    year: p.year,
    month: p.month,
    day,
    hour: parseInt(p.hour, 10),
    minute: parseInt(p.minute, 10),
    weekday: new Date(Date.UTC(parseInt(p.year, 10), parseInt(p.month, 10) - 1, day)).getUTCDay(),
    time: `${p.hour}:${p.minute}`,
  }
}

module.exports = { bucharestClock, FRIDAY, RO_WEEKDAYS_SHORT }

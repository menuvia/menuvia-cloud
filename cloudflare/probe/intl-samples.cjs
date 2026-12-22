// cloudflare/probe/intl-samples.cjs
// Formatările din emailuri, SMS-uri și notificări, pe instante fixe. Rulate și în
// workerd, și în Node, apoi comparate: testele repo-ului îngheață textele doar pe
// Node, iar cele două runtime-uri aduc fiecare datele lor ICU.
'use strict'

const LOCALES = ['ro-RO', 'en-GB', 'en-US', 'fr-FR', 'de-DE', 'it-IT', 'es-ES', 'hu-HU']
const INSTANT = new Date('2026-11-16T22:30:00Z')
const TZ = 'Europe/Bucharest'

function intlSamples() {
  const out = {}
  for (const locale of LOCALES) {
    out[`${locale} zi lungă`] = INSTANT.toLocaleDateString(locale, {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      timeZone: TZ,
    })
    out[`${locale} zi scurtă`] = INSTANT.toLocaleDateString(locale, { day: 'numeric', month: 'short', timeZone: TZ })
    out[`${locale} oră`] = INSTANT.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', timeZone: TZ })
    out[`${locale} RON`] = new Intl.NumberFormat(locale, { style: 'currency', currency: 'RON' }).format(1234.5)
    out[`${locale} plural`] = [0, 1, 2, 19, 20, 21, 101].map((n) => new Intl.PluralRules(locale).select(n)).join(',')
    out[`${locale} rezolvat`] = new Intl.DateTimeFormat(locale).resolvedOptions().locale
  }
  return out
}

module.exports = { intlSamples }

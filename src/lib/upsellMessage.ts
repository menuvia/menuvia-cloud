// src/lib/upsellMessage.ts — mesajul sugestiilor din coș, așa cum îl vede
// oaspetele (QrCartSheet).
//
// `checkout_suggestion_settings.message` ține ori textul scris de restaurant,
// ori un implicit pus de NOI: valoarea coloanei din mig 023 (în română) sau ce
// salva Setări la prima pornire a sugestiilor, în limba de bază a meniului.
// Implicitele acelea începeau cu un emoji, iar rândurile salvate atunci îl au
// și azi. Le recunoaștem prin potrivire EXACTĂ și le lăsăm deoparte: coșul cade
// pe textul tradus (`qc_upsell`). Orice alt text e al restaurantului și rămâne
// neschimbat, cu tot cu emoji-urile lui.
//
// Lista e ÎNGHEȚATĂ: descrie ce s-a salvat deja, nu urmează implicitele de azi
// din `lib/settingsLang.ts` (care nu mai au emoji).
const LEGACY_DEFAULTS: ReadonlySet<string> = new Set(
  [
    'Înainte să trimiți... ai vrea ceva în plus?',
    'Before you send… would you like anything else?',
    'Bevor du bestellst … darf es noch etwas sein?',
    'Avant d’envoyer… envie d’autre chose ?',
    'Prima di inviare… vuoi qualcos’altro?',
    'Mielőtt elküldöd… kérsz még valamit?',
    'Antes de enviar… ¿quieres algo más?',
  ].map((text) => `🍰 ${text}`),
)

/** Mesajul restaurantului sau `undefined` când nu e unul (lipsă ori implicitul
 *  vechi) — apelantul pune atunci textul tradus. */
export function customUpsellMessage(message: string | null | undefined): string | undefined {
  return message == null || LEGACY_DEFAULTS.has(message) ? undefined : message
}

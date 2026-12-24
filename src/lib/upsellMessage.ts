// src/lib/upsellMessage.ts — mesajul sugestiilor din coș, așa cum îl vede
// oaspetele (QrCartSheet).
//
// `checkout_suggestion_settings.message` ține ori textul scris de restaurant,
// ori un implicit pus de NOI: valoarea coloanei (mig 023, în română) sau ce
// salva Setări la prima pornire a sugestiilor, în limba de bază a meniului.
// Implicitele acelea începeau cu un emoji. Mig 345 l-a scos din implicitul
// coloanei și din rândurile localurilor cu meniul de bază în română; pe
// celelalte, și în textele salvate din Setări, a rămas. Le recunoaștem prin
// potrivire EXACTĂ și le lăsăm deoparte: coșul cade pe textul tradus
// (`qc_upsell`). Orice alt text e al restaurantului și rămâne neschimbat, cu tot
// cu emoji-urile lui.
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

// Implicitul coloanei din mig 345. E românesc pe ORICE restaurant, deci pe un
// meniu cu altă limbă de bază nu e un mesaj al localului, ci textul nostru în
// limba greșită.
const COLUMN_DEFAULT = 'Înainte să trimiți... ai vrea ceva în plus?'

/** Mesajul restaurantului sau `undefined` când nu e unul (lipsă ori un implicit
 *  al nostru) — apelantul pune atunci textul tradus. `lang` = limba de bază a
 *  meniului, în care e scris mesajul. */
export function customUpsellMessage(
  message: string | null | undefined,
  lang: string,
): string | undefined {
  if (message == null || LEGACY_DEFAULTS.has(message)) return undefined
  if (message === COLUMN_DEFAULT && lang !== 'ro') return undefined
  return message
}

// ─────────────────────────────────────────────────────────────
// settingsForm — regulile PURE ale formularului de Setări (lotul C7c).
//
// (1) Care secțiune are câmpuri salvate cu „Salvează" (butonul de sus apare
//     DOAR acolo): pe Planul 1, „Meniu QR" are numai carduri care se salvează
//     singure (module, SMS), iar un „Salvează" care trimitea tot rândul și
//     spunea „Salvat" fără să fi salvat nimic era o minciună.
// (2) Orele și intervalele ridicării: un „9" (fără minute) ajungea în
//     `pickup_settings.open_hours`, iar `buildPickupSlots` (lib/pickupSlots.ts)
//     întorcea atunci ZERO sloturi — oaspeții nu mai puteau comanda pentru
//     ridicare, fără niciun avertisment. Validarea acceptă orele pe care
//     `buildPickupSlots` le citește cu sens, inclusiv „24:30" (00:30 după
//     miezul nopții); e DELIBERAT mai strictă la ce n-are sens („25:00",
//     „9:60"): un asemenea program vechi, deși produce sloturi, blochează
//     „Salvează" pe „Comenzi" până e retastat. Intervalele de minute
//     aruncau orice tastă în afara plajei, deci câmpul nu putea fi golit sau
//     retastat.
// (3) Schimbarea slug-ului: adresa veche /m/<slug> nu are alias (mig 096b,
//     `get_restaurant_by_slug` rezolvă doar slug-ul curent), deci QR-ul general
//     tipărit, linkurile publicate și pagina de rezervări mor imediat. Se
//     compară slug-urile NORMALIZATE ca în RPC (mig 148): „bistro-test-" e
//     tot „bistro-test", deci nicio confirmare și niciun RPC.
// ─────────────────────────────────────────────────────────────
import type { SettingsSection } from './dashboardNav'
import type { PlanSurface } from './planSurface'

export interface MinutesRange {
  readonly min: number
  readonly max: number
}

/** Pregătirea minimă a unei ridicări (minute) — plaja de dinainte a câmpului. */
export const PICKUP_LEAD_RANGE: MinutesRange = { min: 5, max: 240 }
/** Intervalul dintre sloturile de ridicare (minute). */
export const PICKUP_SLOT_RANGE: MinutesRange = { min: 5, max: 60 }

// Orele de ridicare: forma pe care o poate ține câmpul VECHI (text liber —
// „9:00", „24:00", „9:5") ȘI pe care `buildPickupSlots` o citește corect.
// Ora are 1–2 cifre, minutul 1–2 cifre (`split(':')` + `Number`: „9:5" =
// 09:05), secundele sunt opționale (le poate întoarce un <input type="time">
// cu `step`; `buildPickupSlots` le ignoră). „24:00" e miezul nopții de la
// capătul zilei (Date.UTC trece ora 24 în ziua următoare, ca „00:00" pe
// ramura peste miezul nopții, mig 201). „24:30" = 00:30 a doua zi, dar NU e
// aceeași fereastră ca „00:30": închiderea „24:MM" nu intră niciodată pe
// ramura peste miezul nopții, deci între 00:00 și 00:MM `buildPickupSlots`
// oferă sloturile de AZI de la deschidere, nu restul serii de ieri (recenzia
// CodeRabbit pe #415) — vezi `pickupLegacyNotes`. Secundele pot avea fracții („12:30:15.250",
// `step` sub o secundă). Recenzia lotului C7c: varianta strictă
// (doar HH:MM, 00–23) respingea valori salvate cu care oaspeții COMANDĂ, iar
// câmpul `type="time"` le afișa goale, cu eroare. Respinse rămân formele care
// dau ZERO sloturi („9", „9.00", „9 AM", gol) și cele fără sens („25:00",
// „9:60") — acestea din urmă mai strict decât `buildPickupSlots`, deliberat.
const PICKUP_TIME = /^(\d{1,2}):(\d{1,2})(?::[0-5]\d(?:\.\d{1,3})?)?$/

function parsePickupTime(value: unknown): { hour: number; minute: number } | null {
  if (typeof value !== 'string') return null
  // `Number` ignoră spațiile, deci și `buildPickupSlots` citește „ 09:00".
  const m = PICKUP_TIME.exec(value.trim())
  if (!m) return null
  const hour = Number(m[1])
  const minute = Number(m[2])
  if (minute > 59 || hour > 24) return null
  return { hour, minute }
}

/** O oră de ridicare validă (citită cu sens de `buildPickupSlots`). */
export function isPickupTime(value: unknown): value is string {
  return parsePickupTime(value) != null
}

const pad2 = (n: number) => String(n).padStart(2, '0')

/**
 * Valoarea dată unui `<input type="time">`: acesta acceptă DOAR „HH:MM" și
 * golește orice altceva (sanitizarea browserului), deci o oră salvată „9:00"
 * apărea ca un câmp gol. Se completează cu zero („9:00" → „09:00", „9:5" →
 * „09:05"), „24:MM" se arată „00:MM" (câmpul nu poate arăta ora 24 — de aceea
 * `pickupLegacyNotes` pune lângă el valoarea salvată), iar o oră ilizibilă
 * dă „" — câmpul gol cu eroarea de sub el. Doar afișare: formularul păstrează
 * valoarea salvată până o schimbă omul.
 */
export function pickupTimeInputValue(value: unknown): string {
  const t = parsePickupTime(value)
  if (!t) return ''
  return `${pad2(t.hour === 24 ? 0 : t.hour)}:${pad2(t.minute)}`
}

/** Notele de lângă câmpurile `type="time"`: valoarea veche „24:MM” salvată. */
export interface PickupLegacyNotes {
  readonly open?: string
  readonly close?: string
}

/**
 * Ce câmp de ridicare trebuie să-și arate valoarea veche „24:MM” (normalizată:
 * „24:5” → „24:05”). Câmpul `type="time"` o arată „00:MM”, dar perechea
 * salvată nu dă mereu sloturile perechii afișate (recenzia CodeRabbit pe
 * #415): `buildPickupSlots` (lib/pickupSlots.ts) pune ora 24 în ziua
 * URMĂTOARE și decide ramura peste miezul nopții pe instantele astfel
 * obținute. Cu „24:N” deschiderea și „24:M” închiderea, pe cazuri:
 *   - doar închiderea „24:M”: fereastra e mereu [deschidere, mâine 00:M];
 *     afișat „00:M” devine program peste miezul nopții, care între 00:00 și
 *     00:M oferă restul serii de IERI → diferă dacă M > 0 („24:00” ≡ „00:00”);
 *   - doar deschiderea „24:N”: după închidere, perechea salvată oferă
 *     sloturile de MÂINE de la 00:N (cu închiderea „00:00”, doar slotul de la
 *     miezul nopții următoare), cea afișată altceva → diferă MEREU;
 *   - ambele: perechea diferă dacă M > 0. Închiderea e mereu de vină (scoasă
 *     singură, schimbă sloturile), deschiderea doar când M > N (atunci
 *     fereastra salvată e numai MÂINE, 00:N–00:M); cu M ≤ N „24:N” se
 *     poartă exact ca „00:N”, iar „24:00”–„24:00” ≡ „00:00”–„00:00”.
 * Câmpul fără notă arată exact ce se întâmplă. SY9b o dovedește prin
 * comparație exhaustivă cu `buildPickupSlots`. O salvare fără atingerea
 * câmpului păstrează valoarea brută (formularul nu o rescrie); o oră
 * ilizibilă nu primește notă (câmpul are eroare).
 */
export function pickupLegacyNotes(open: unknown, close: unknown): PickupLegacyNotes {
  const o = parsePickupTime(open)
  const c = parsePickupTime(close)
  if (!o || !c) return {}
  const legacy = (t: { minute: number }) => `24:${pad2(t.minute)}`
  const openLegacy = o.hour === 24
  const closeLegacy = c.hour === 24
  const notes: { open?: string; close?: string } = {}
  if (openLegacy && (!closeLegacy || c.minute > o.minute)) notes.open = legacy(o)
  if (closeLegacy && c.minute > 0) notes.close = legacy(c)
  return notes
}

/** Numărul întreg de minute din câmp, DOAR dacă e în plajă; altfel `null`. */
export function parseMinutes(raw: string, range: MinutesRange): number | null {
  const s = raw.trim()
  if (!/^\d+$/.test(s)) return null
  const n = Number(s)
  return n >= range.min && n <= range.max ? n : null
}

/**
 * La ieșirea din câmp: un număr întreg în afara plajei se aduce la capătul ei
 * (300 → 240, 4 → 5); un câmp gol sau ne-numeric rămâne `null` — atunci câmpul
 * arată eroarea, nu ghicește o valoare.
 */
export function clampMinutes(raw: string, range: MinutesRange): number | null {
  const s = raw.trim()
  if (!/^\d+$/.test(s)) return null
  return Math.min(range.max, Math.max(range.min, Number(s)))
}

/**
 * Secțiunea randează cel puțin un card salvat cu „Salvează" (formularul
 * paginii). Restaurant și Aspect meniu sunt numai formular; Abonament & cont
 * are doar acțiuni cu salvare proprie; „Comenzi & plăți" are formular DOAR cu
 * ridicarea (`pickup`) sau cu comenzile (`ordering`: sugestiile la coș și
 * programul de fidelizare) — pe Planul 1 și pe planul NECUNOSCUT rămân numai
 * cardurile care se salvează singure (module, SMS).
 */
export function sectionHasFormFields(
  section: SettingsSection,
  surface: PlanSurface | null,
): boolean {
  switch (section) {
    case 'restaurant':
    case 'menu':
      return true
    case 'orders':
      return surface?.pickup === true || surface?.ordering === true
    case 'account':
      return false
  }
}

/**
 * Slug-ul exact cum îl va scrie `change_restaurant_slug` (mig 148): litere mici,
 * orice șir de caractere non-alfanumerice → o cratimă, fără cratime la capete.
 * Câmpul păstrează la tastare cratimele duble/finale („bistro-test-"), deci o
 * comparație pe textul brut vedea o „schimbare" pe care serverul o anulează.
 */
export function normalizeSlugLikeServer(raw: string | null | undefined): string {
  return (raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

/**
 * Câmpul de slug cere RPC-ul: are text și, normalizat, diferă de slug-ul
 * salvat. Un text care se normalizează la gol tot pleacă la server (care îl
 * refuză cu mesaj), ca înainte — nu se aruncă tăcut.
 */
export function slugNeedsRpc(
  saved: string | null | undefined,
  next: string | null | undefined,
): boolean {
  if ((next ?? '').trim() === '') return false
  return normalizeSlugLikeServer(next) !== normalizeSlugLikeServer(saved)
}

/**
 * Schimbarea slug-ului cere confirmare doar când există o adresă VECHE care
 * moare: un restaurant fără slug salvat n-are încă linkuri de pierdut, iar un
 * slug care se normalizează la cel salvat (sau la nimic) nu schimbă adresa.
 */
export function slugChangeNeedsConfirm(
  saved: string | null | undefined,
  next: string | null | undefined,
): boolean {
  const before = normalizeSlugLikeServer(saved)
  const after = normalizeSlugLikeServer(next)
  return before !== '' && after !== '' && after !== before
}

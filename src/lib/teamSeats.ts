// ─────────────────────────────────────────────────────────────
// teamSeats.ts — locurile din echipă (lotul C7b)
// ─────────────────────────────────────────────────────────────
// Limita de membri a planului (`max_team_members`, mig 131/290) se impune în
// DATE la `accept_invite` și numără TOȚI membrii, owner-ul inclus. Fila Echipă
// arăta doar „N membri”, fără limită, iar patronul putea trimite invitații
// peste ea: invitatul își făcea cont ca să primească o eroare. Contorul de aici
// e oglinda verificării din `send-invite.js` (membri + invitațiile în așteptare
// cu adrese DISTINCTE), care respinge cu 409 `team_member_limit`. Serverul
// rămâne autoritatea: un plan necunoscut lasă formularul deschis.
//
// Planul aparține RESTAURANTULUI: limita vine din `useFeatures(restaurantId)`
// (regula 3), nu din `profile.plan`. Se citește `limit` BRUT, ca în trigger
// (care ignoră `enabled`); `getLimit` ar întoarce 0 pe un feature oprit.
import type { RestaurantFeatures } from './features'

// Peste acest plafon limita e „practic nelimitată” (pro = 1000, enterprise =
// null) și contorul nu se afișează — serverul o impune oricum.
const DISPLAY_MAX = 1000

export type TeamSeats =
  /** Planul sau lista nu sunt (încă) cunoscute → fără contor; serverul decide. */
  | { kind: 'unknown' }
  /** Fără limită (sau una ≥ 1000) → fără contor, formularul rămâne deschis. */
  | { kind: 'unlimited' }
  /** `used` = membri + invitații în așteptare; `full` = nu mai încape nimeni. */
  | { kind: 'limited'; used: number; limit: number; full: boolean }

const normalizeEmail = (e: string): string => e.trim().toLowerCase()

/**
 * Locurile din echipă. `membersCount` = `null` cât timp lista n-a fost
 * încărcată (contorul nu are voie să spună „0 din 10” înaintea ei).
 * `pendingEmails` = adresele invitațiilor în așteptare; o adresă cu două
 * rânduri (retrimitere) ocupă UN loc. `null` = lista NU e cunoscută
 * (interogarea a eșuat): o listă necitită nu e dovada că nu există
 * invitații, deci contorul tace și decide serverul (recenzie #399).
 */
export function teamSeats(
  features: RestaurantFeatures | null,
  membersCount: number | null,
  pendingEmails: readonly string[] | null,
): TeamSeats {
  const entry = features?.features?.max_team_members
  if (!entry || membersCount === null || pendingEmails === null) return { kind: 'unknown' }
  const limit: unknown = entry.limit
  if (limit === null) return { kind: 'unlimited' }
  if (typeof limit !== 'number' || !Number.isFinite(limit) || limit < 0) return { kind: 'unknown' }
  if (limit >= DISPLAY_MAX) return { kind: 'unlimited' }
  const pending = new Set(pendingEmails.map(normalizeEmail).filter((e) => e !== ''))
  const used = membersCount + pending.size
  return { kind: 'limited', used, limit, full: used >= limit }
}

/**
 * Adresa tastată are deja o invitație în așteptare? Atunci trimiterea o
 * ÎNLOCUIEȘTE (nu ocupă un loc nou) — serverul n-o blochează, deci
 * retrimiterea rămâne posibilă și cu echipa completă sau peste limită.
 */
export function isPendingInviteEmail(pendingEmails: readonly string[], email: string): boolean {
  const e = normalizeEmail(email)
  return e !== '' && pendingEmails.some((p) => normalizeEmail(p) === e)
}

/**
 * Trimiterea către `email` e oprită de locuri? DOAR cu echipa plină ȘI o
 * adresă fără invitație în așteptare. Retrimiterea nu se oprește NICIODATĂ,
 * nici când echipa e PESTE limită (`used > limit`: invitații dinainte de C7b,
 * downgrade, doi manageri simultan) — înlocuiește un loc, nu adaugă unul.
 * Oglinda EXACTĂ a lui `teamSeatsFull` din send-invite.js (INV19).
 */
export function inviteSeatBlocked(
  seats: TeamSeats,
  pendingEmails: readonly string[] | null,
  email: string,
): boolean {
  if (seats.kind !== 'limited' || !seats.full || pendingEmails === null) return false
  return !isPendingInviteEmail(pendingEmails, email)
}

interface PendingInviteRow {
  email: string
  expires_at: string
}

/**
 * Adresele invitațiilor încă VALABILE la momentul `nowMs`. Lista din fila
 * Echipă e citită cu `expires_at > acum` la ÎNCĂRCARE; o invitație care
 * expiră cât fila stă deschisă nu mai ține un loc pe server (send-invite.js
 * filtrează tot pe `gt expires_at`), deci nici aici — altfel o adresă nouă
 * ar fi oprită de un loc care nu mai e ocupat (recenzie #399). Un termen
 * ilizibil rămâne numărat (serverul n-are cum să aibă unul).
 */
export function livePendingEmails(invites: readonly PendingInviteRow[], nowMs: number): string[] {
  return invites.filter((i) => !(Date.parse(i.expires_at) <= nowMs)).map((i) => i.email)
}

/** Următorul termen de expirare DUPĂ `nowMs` (ms), sau `null` dacă nu e niciunul. */
export function nextInviteExpiry(invites: readonly PendingInviteRow[], nowMs: number): number | null {
  let next: number | null = null
  for (const i of invites) {
    const t = Date.parse(i.expires_at)
    if (Number.isFinite(t) && t > nowMs && (next === null || t < next)) next = t
  }
  return next
}

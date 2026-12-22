// Locurile din echipă (lotul C7b) — partea pură a contorului din fila Echipă,
// oglinda verificării din send-invite.js (INV15–INV19 în tests/functions).
// (Prefixul SEAT: verificat cu grep în src/, tests/, e2e/, supabase/, docs/,
// nefolosit înainte.)
//   SEAT1 necunoscut → fără contor: plan necitit, cheie lipsă, listă încă
//         neîncărcată (`null`), limită stricată. Control POZITIV: cu planul și
//         lista cunoscute, contorul apare. Mutația care pică: `membersCount`
//         null tratat ca 0 („1 din 10” înaintea listei).
//   SEAT2 nelimitat: `limit: null` și limita „practic nelimitată” (≥ 1000, pro)
//         nu afișează contor; 999 îl afișează. Mutația care pică: pragul scos.
//   SEAT3 ocupat = membri + invitații în așteptare cu adrese DISTINCTE
//         (majuscule / spații); plin la `used >= limit`, liber cu un loc
//         rămas. Mutația care pică: `>` în loc de `>=`, rândurile numărate fără
//         deduplicare.
//   SEAT4 limita se citește BRUT, ca în trigger (care ignoră `enabled`):
//         `enabled: false, limit: 10` dă tot 10. Mutația care pică: `getLimit`
//         (care ar da 0 pe un feature oprit).
//   SEAT5 retrimiterea: adresa cu invitație în așteptare e recunoscută fără
//         diferență de majuscule/spații; adresa goală nu.
//   SEAT6 `inviteSeatBlocked`, oglinda lui `teamSeatsFull` (INV19): echipa
//         PESTE limită (9 membri + A + B = 11 din 10) NU oprește retrimiterea
//         către A, dar oprește o adresă nouă; pe necunoscut/nelimitat/loc liber
//         nu oprește nimic. Control POZITIV: la egalitate (10 din 10) o adresă
//         nouă e oprită. Mutația care pică: excepția de retrimitere scoasă sau
//         condiționată de `used === limit` (doar „plin la egalitate”).
//   SEAT7 (recenzie #399) lista de invitații NECUNOSCUTĂ (`null`, interogarea
//         a eșuat) → `unknown`, deci nimic nu e oprit — nici retrimiterea, nici
//         o adresă nouă; serverul decide. Control POZITIV: aceeași echipă cu
//         lista CITITĂ goală (`[]`) e plină și oprește o adresă nouă. Mutația
//         care pică: `null` tratat ca listă goală (`pendingEmails ?? []`).
//   SEAT8 (recenzie #399) invitațiile EXPIRATE nu țin un loc: `livePendingEmails`
//         păstrează doar termenele de după „acum” (la egalitate e expirată, ca
//         `gt expires_at` pe server); `nextInviteExpiry` dă cel mai apropiat
//         termen viitor (sau `null`), din care fila își programează
//         recalcularea. Control POZITIV: cu „acum” înaintea expirării, adresa
//         ocupă locul. Mutația care pică: filtrul de expirare scos (2 membri +
//         invitația expirată = 3 din 3 → adresa nouă oprită).
import { describe, expect, it } from 'vitest'
import {
  inviteSeatBlocked,
  isPendingInviteEmail,
  livePendingEmails,
  nextInviteExpiry,
  teamSeats,
} from '../teamSeats'
import type { RestaurantFeatures } from '../features'

const plan = (limit: number | null, enabled = true): RestaurantFeatures => ({
  plan: 'growth',
  features: { max_team_members: { enabled, limit } },
})

describe('teamSeats', () => {
  it('SEAT1: necunoscut fără plan, fără cheie, fără listă sau cu limită stricată', () => {
    expect(teamSeats(null, 3, [])).toEqual({ kind: 'unknown' })
    expect(teamSeats({ plan: 'growth', features: {} }, 3, [])).toEqual({ kind: 'unknown' })
    expect(teamSeats(plan(10), null, ['a@x.ro'])).toEqual({ kind: 'unknown' })
    expect(teamSeats(plan(-1), 3, [])).toEqual({ kind: 'unknown' })
    expect(teamSeats(plan(Number.NaN), 3, [])).toEqual({ kind: 'unknown' })
    // Control pozitiv: planul și lista cunoscute.
    expect(teamSeats(plan(10), 3, [])).toEqual({ kind: 'limited', used: 3, limit: 10, full: false })
  })

  it('SEAT2: nelimitat pe null și de la 1000 în sus', () => {
    expect(teamSeats(plan(null), 40, [])).toEqual({ kind: 'unlimited' })
    expect(teamSeats(plan(1000), 40, [])).toEqual({ kind: 'unlimited' })
    expect(teamSeats(plan(999), 40, [])).toMatchObject({ kind: 'limited', limit: 999 })
  })

  it('SEAT3: membri + adrese distincte în așteptare; plin la egalitate', () => {
    const pending = [' Ana@X.ro', 'ana@x.ro', 'ion@x.ro', '']
    expect(teamSeats(plan(10), 8, pending)).toEqual({ kind: 'limited', used: 10, limit: 10, full: true })
    expect(teamSeats(plan(10), 7, pending)).toEqual({ kind: 'limited', used: 9, limit: 10, full: false })
    // Peste limită (ex. după o schimbare de plan): rămâne plin.
    expect(teamSeats(plan(1), 4, [])).toEqual({ kind: 'limited', used: 4, limit: 1, full: true })
  })

  it('SEAT4: limita brută, chiar cu `enabled: false`', () => {
    expect(teamSeats(plan(10, false), 2, [])).toEqual({ kind: 'limited', used: 2, limit: 10, full: false })
  })

  it('SEAT5: adresa cu invitație în așteptare se recunoaște', () => {
    const pending = ['Nou@Bistro.ro']
    expect(isPendingInviteEmail(pending, '  nou@bistro.RO ')).toBe(true)
    expect(isPendingInviteEmail(pending, 'alt@bistro.ro')).toBe(false)
    expect(isPendingInviteEmail(['', ' '], '')).toBe(false)
  })

  it('SEAT6: peste limită retrimiterea rămâne deschisă, o adresă nouă nu', () => {
    const pending = ['a@x.ro', 'b@x.ro']
    const over = teamSeats(plan(10), 9, pending)
    expect(over).toEqual({ kind: 'limited', used: 11, limit: 10, full: true })
    expect(inviteSeatBlocked(over, pending, ' A@X.ro ')).toBe(false)
    expect(inviteSeatBlocked(over, pending, 'nou@x.ro')).toBe(true)
    // Control pozitiv: la egalitate, o adresă nouă e oprită; retrimiterea nu.
    const atCap = teamSeats(plan(10), 8, pending)
    expect(inviteSeatBlocked(atCap, pending, 'nou@x.ro')).toBe(true)
    expect(inviteSeatBlocked(atCap, pending, 'b@x.ro')).toBe(false)
    // Loc liber / nelimitat / necunoscut → nimic oprit.
    expect(inviteSeatBlocked(teamSeats(plan(10), 7, pending), pending, 'nou@x.ro')).toBe(false)
    expect(inviteSeatBlocked({ kind: 'unlimited' }, pending, 'nou@x.ro')).toBe(false)
    expect(inviteSeatBlocked({ kind: 'unknown' }, pending, 'nou@x.ro')).toBe(false)
  })

  it('SEAT7: lista de invitații necunoscută → fără contor, nimic oprit', () => {
    const unknown = teamSeats(plan(2), 2, null)
    expect(unknown).toEqual({ kind: 'unknown' })
    expect(inviteSeatBlocked(unknown, null, 'nou@x.ro')).toBe(false)
    expect(inviteSeatBlocked(unknown, null, 'a@x.ro')).toBe(false)
    // Control pozitiv: aceeași echipă cu lista CITITĂ goală e plină.
    const known = teamSeats(plan(2), 2, [])
    expect(known).toEqual({ kind: 'limited', used: 2, limit: 2, full: true })
    expect(inviteSeatBlocked(known, [], 'nou@x.ro')).toBe(true)
  })

  it('SEAT8: invitațiile expirate nu țin un loc; următorul termen de expirare', () => {
    const T = Date.parse('2026-12-06T12:00:00Z')
    const invites = [
      { email: 'vechi@x.ro', expires_at: '2026-12-06T11:59:59Z' },
      { email: 'fix@x.ro', expires_at: '2026-12-06T12:00:00Z' },
      { email: 'viu@x.ro', expires_at: '2026-12-07T12:00:00Z' },
      { email: 'curand@x.ro', expires_at: '2026-12-06T13:00:00Z' },
    ]
    expect(livePendingEmails(invites, T)).toEqual(['viu@x.ro', 'curand@x.ro'])
    expect(nextInviteExpiry(invites, T)).toBe(Date.parse('2026-12-06T13:00:00Z'))
    expect(nextInviteExpiry(invites, Date.parse('2026-12-08T00:00:00Z'))).toBeNull()
    // Echipa de 2 din 3 cu o invitație expirată: locul e liber.
    const one = [{ email: 'a@x.ro', expires_at: '2026-12-06T11:00:00Z' }]
    const after = livePendingEmails(one, T)
    expect(inviteSeatBlocked(teamSeats(plan(3), 2, after), after, 'nou@x.ro')).toBe(false)
    // Control pozitiv: înainte de expirare, invitația ocupă locul.
    const before = livePendingEmails(one, Date.parse('2026-12-06T10:00:00Z'))
    expect(inviteSeatBlocked(teamSeats(plan(3), 2, before), before, 'nou@x.ro')).toBe(true)
  })
})

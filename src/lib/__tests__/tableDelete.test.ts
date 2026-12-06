// Lotul C5c — citirea refuzului „masa e folosită” (mig 336: hint
// `table_in_use`, DETAIL = codurile blocanților).
//
//   C5cTD1  hint `table_in_use` + DETAIL cu toate codurile → lista, în ordinea
//           serverului, fără dubluri și fără spații.
//           Mutația care pică: citirea codurilor din `message` în loc de
//           `details` (textul românesc nu le conține).
//   C5cTD2  DETAIL lipsă / doar coduri necunoscute → `[]` (refuz generic, NU
//           `null`): un server mai nou rămâne refuz.
//           Mutația care pică: `return null` când DETAIL lipsește — ecranul ar
//           cădea pe toast-ul generic și n-ar mai oferi dezactivarea.
//   C5cTD3  control: orice altă eroare (alt hint, fără hint, null, șir) → `null`.
//           Mutația care pică: potrivirea pe orice hint.
import { describe, expect, it } from 'vitest'
import { tableInUseBlockers } from '../tableDelete'

describe('tableInUseBlockers', () => {
  it('C5cTD1 citește codurile din DETAIL, în ordine, fără dubluri', () => {
    expect(
      tableInUseBlockers({
        message: 'Masa „M1” nu poate fi ștearsă: are comenzi deschise.',
        hint: 'table_in_use',
        details: 'open_orders, open_session,reservations,online_payments,open_orders',
      }),
    ).toEqual(['open_orders', 'open_session', 'reservations', 'online_payments'])
    expect(tableInUseBlockers({ hint: 'table_in_use', details: 'reservations' })).toEqual(['reservations'])
  })

  it('C5cTD2 DETAIL lipsă sau necunoscut → refuz generic ([])', () => {
    expect(tableInUseBlockers({ hint: 'table_in_use' })).toEqual([])
    expect(tableInUseBlockers({ hint: 'table_in_use', details: null })).toEqual([])
    expect(tableInUseBlockers({ hint: 'table_in_use', details: 'future_thing' })).toEqual([])
  })

  it('C5cTD3 control: alte erori nu sunt refuzul „masa e folosită”', () => {
    expect(tableInUseBlockers(null)).toBeNull()
    expect(tableInUseBlockers('table_in_use')).toBeNull()
    expect(tableInUseBlockers({ message: 'permission denied', code: '42501' })).toBeNull()
    expect(tableInUseBlockers({ hint: 'table_limit', details: 'open_orders' })).toBeNull()
  })
})

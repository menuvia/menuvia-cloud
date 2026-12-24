// Vizita fondatorului / partenerului în RestaurantContext: `founderViewId`
// numește rândul injectat și trăiește cât el.
//
// Restaurantele: `ra`, `rb` = membership-uri reale; `rx` = vizitat (membership
// sintetic, rol din `my_role`).
//
//   RCV1  rx → ra → rx: înapoi pe rx vizita e tot vizită (`isFounderVisit`), deci
//         controalele de scriere rămân ascunse. [PICĂ: `founderViewId` golit la
//         comutare, cu rândul injectat rămas „manager” în listă]
//   RCV2  pe ra nu e nicio vizită, iar rx nu se numără la „Toate locațiile”;
//         cheia e ștearsă, deci o pagină reîncărcată pornește pe ra, fără rx.
//         [PICĂ: cheia păstrată la comutare; `founderViewId` golit → rx numărat]
//   RCV3  întoarcerea pe rx rescrie cheile (cu originea de la intrare): o pagină
//         reîncărcată rămâne pe rx, în vizită. [PICĂ: fără rescriere → ra]
//   RCV4  `reloadMemberships` de pe ra scoate rândul vizitat (lista de restaurante
//         recitită odată cu el nu-l mai are); de pe rx îl păstrează.
//         [PICĂ: rândul păstrat necondiționat / scos necondiționat]
//   RCV5  apartenență reală primită în timpul vizitei: după recitire nu mai e
//         vizită. [PICĂ: `founderViewId` neatins de recitire]
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, act, waitFor, cleanup } from '@testing-library/react'

const m = vi.hoisted(() => ({
  user: { id: 'u1' },
  memberRows: [] as unknown[],
  role: 'manager' as string | null,
}))

vi.mock('../AuthContext', () => ({ useAuth: () => ({ user: m.user, loading: false }) }))

vi.mock('../../lib/supabase', () => ({
  supabase: {
    from: (table: string) => {
      const b: Record<string, unknown> = {}
      b.select = () => b
      b.eq = () => b
      b.order = () => Promise.resolve({ data: m.memberRows, error: null })
      b.maybeSingle = () =>
        Promise.resolve({ data: table === 'restaurants' ? rest('rx') : null, error: null })
      return b
    },
    rpc: () => Promise.resolve({ data: m.role, error: null }),
  },
}))

import { RestaurantProvider, useRestaurantCtx } from '../RestaurantContext'
import { getFounderView, getFounderViewOrigin, storeFounderView } from '../../lib/founder'
import { hasMultipleLocations } from '../../lib/locations'
import { isFounderVisit } from '../../lib/partnerAccess'

function rest(id: string) {
  return { id, name: id.toUpperCase(), slug: id, timezone: null, country: 'RO' }
}
function member(id: string, role: string) {
  return { restaurant_id: id, role, restaurant: rest(id) }
}

type Ctx = ReturnType<typeof useRestaurantCtx>
let ctx: Ctx

function Probe() {
  ctx = useRestaurantCtx()
  return <div data-testid="active">{ctx.loading ? 'loading' : ctx.activeId}</div>
}

// Montare la rece = pagina reîncărcată: localStorage rămâne, state-ul nu.
async function mount(expectedActive: string) {
  cleanup()
  render(
    <RestaurantProvider>
      <Probe />
    </RestaurantProvider>,
  )
  await waitFor(() => expect(screen.getByTestId('active').textContent).toBe(expectedActive))
}

const go = (id: string) => act(() => ctx.setActive(id))
const ids = () => ctx.memberships.map((x) => x.restaurant_id)

beforeEach(() => {
  localStorage.clear()
  m.memberRows = [member('ra', 'owner')]
  m.role = 'manager'
  storeFounderView('rx', 'founder', 'u1')
})

describe('vizita după o comutare din selector', () => {
  it('RCV1: rx → ra → rx rămâne vizită', async () => {
    await mount('rx')
    expect(isFounderVisit(ctx)).toBe(true)

    go('ra')
    expect(isFounderVisit(ctx)).toBe(false)
    expect(ctx.activeRole).toBe('owner')
    // Rândul vizitat e în selector, deci se poate alege din nou.
    expect(ids()).toContain('rx')

    go('rx')
    expect(ctx.activeRole).toBe('manager')
    expect(isFounderVisit(ctx)).toBe(true)
  })

  it('RCV2: pe restaurantul propriu vizita s-a încheiat', async () => {
    await mount('rx')
    go('ra')
    expect(hasMultipleLocations(ctx.memberships, ctx.founderViewId)).toBe(false)
    expect(getFounderView('u1')).toBeNull()

    await mount('ra')
    expect(ids()).toEqual(['ra'])
    expect(ctx.founderViewId).toBeNull()
  })

  it.each(['founder', 'afiliat'] as const)(
    'RCV3: întoarcerea rescrie cheile, cu originea %s',
    async (origin) => {
      storeFounderView('rx', origin, 'u1')
      m.role = origin === 'founder' ? 'manager' : null
      await mount('rx')
      go('ra')
      go('rx')
      expect(getFounderView('u1')).toBe('rx')
      expect(getFounderViewOrigin('u1')).toBe(origin)

      await mount('rx')
      expect(ctx.founderViewId).toBe('rx')
      expect(ctx.activeRole).toBe(origin === 'founder' ? 'manager' : 'partner')
    },
  )
})

describe('reloadMemberships și rândul vizitat', () => {
  it('RCV4: scos după comutare, păstrat cât e activ', async () => {
    await mount('rx')
    m.memberRows = [member('ra', 'owner'), member('rb', 'manager')]
    await act(async () => {
      await ctx.reloadMemberships()
    })
    expect(ids()).toEqual(['ra', 'rb', 'rx'])
    expect(isFounderVisit(ctx)).toBe(true)

    go('ra')
    await act(async () => {
      await ctx.reloadMemberships()
    })
    expect(ids()).toEqual(['ra', 'rb'])
    expect(ctx.founderViewId).toBeNull()
  })

  it('RCV5: apartenența reală primită între timp încheie vizita', async () => {
    await mount('rx')
    m.memberRows = [member('ra', 'owner'), member('rx', 'manager')]
    await act(async () => {
      await ctx.reloadMemberships()
    })
    expect(ids()).toEqual(['ra', 'rx'])
    expect(isFounderVisit(ctx)).toBe(false)
  })
})

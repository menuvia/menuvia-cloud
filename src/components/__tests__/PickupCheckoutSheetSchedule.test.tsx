// Foaia de ridicare și programul categoriilor (lotul C4b, mig 335).
//
// create_order judecă ridicarea la ora ALEASĂ (`coalesce(p_pickup_time,
// now())`), deci un slot la care o linie din coș nu se servește se termină cu
// `category_unavailable` DUPĂ ce oaspetele și-a completat numele și telefonul.
// Foaia oferă doar sloturile fără blocaje, iar când nu rămâne niciunul numește
// liniile cu alt program și NU trimite.
//   C4B-P1  slotul la care o linie e închisă nu e oferit; cel liber da, iar
//           comanda pleacă pe el. Mutația care pică: grila pe `slots`, nu pe
//           `openSlots` (apar ambele butoane). Control pozitiv: fără prop,
//           ambele sloturi.
//   C4B-P2  niciun slot comun → alertă cu numele liniilor, „Trimite” blocat,
//           createOrder NEapelat. Mutațiile care pică: `noCommonSlot` scos din
//           `submitBlocked` (butonul activ); alerta fără nume (`{items}` gol).
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

const { createOrderMock, SLOT_A, SLOT_B } = vi.hoisted(() => ({
  createOrderMock: vi.fn(),
  SLOT_A: '2026-12-07T08:30:00.000Z',
  SLOT_B: '2026-12-07T09:30:00.000Z',
}))

vi.mock('../../lib/orders', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/orders')>()
  // Totalul de după trimitere (lotul C8b) se citește de la server: aici, fără.
  return { ...actual, createOrder: createOrderMock, getOrderPublicStatus: async () => null }
})
vi.mock('../../lib/pickupSlots', () => ({
  buildPickupSlots: () => [SLOT_A, SLOT_B],
}))

import PickupCheckoutSheet from '../PickupCheckoutSheet'
import { getTheme } from '../../lib/themes'
import { makeRestaurant, makeCartItem } from './fixtures'
import type { CreateOrderArgs } from '../../lib/orders'

const PUB = {
  bg: '#fff',
  surface: '#f6f6f6',
  text: '#111',
  text2: '#444',
  text3: '#777',
  border: '#ddd',
  borderStrong: '#bbb',
}

function renderSheet(closedCartLinesAt?: (at: Date) => readonly string[]) {
  return render(
    <PickupCheckoutSheet
      restaurant={makeRestaurant({ slug: 'demo-sched' })}
      cart={[makeCartItem({ quantity: 1 })]}
      cartTotal={30}
      theme={getTheme('cafe')}
      accent="#c8102e"
      PUB={PUB}
      onClose={() => {}}
      onSuccess={vi.fn()}
      closedCartLinesAt={closedCartLinesAt}
    />,
  )
}

// Sloturile după FORMĂ (eticheta depinde de fusul orar al runner-ului).
const slotButtons = () => screen.queryAllByRole('button').filter((b) => /^✓?\d{1,2}:\d{2}$/.test(b.textContent ?? ''))

describe('C4B-P foaia de ridicare și programul categoriilor', () => {
  beforeEach(() => {
    sessionStorage.clear()
    createOrderMock.mockReset()
  })

  it('C4B-P1 slotul blocat nu e oferit; comanda pleacă pe cel liber', async () => {
    const first = renderSheet()
    expect(slotButtons()).toHaveLength(2) // control pozitiv: fără program, ambele
    first.unmount()

    createOrderMock.mockResolvedValue({ id: 'o1', short_id: 'ABC123', status: 'new', total: 30 })
    renderSheet((at) => (at.toISOString() === SLOT_A ? ['Omletă'] : []))
    expect(slotButtons()).toHaveLength(1)
    await userEvent.type(screen.getByPlaceholderText('Ion Popescu'), 'Ana Pop')
    await userEvent.type(screen.getByPlaceholderText('07XX XXX XXX'), '0722000111')
    await userEvent.click(slotButtons()[0])
    await userEvent.click(screen.getByRole('button', { name: /trimite comanda/i }))
    await waitFor(() => expect(createOrderMock).toHaveBeenCalledTimes(1))
    expect((createOrderMock.mock.calls[0][0] as CreateOrderArgs).pickup_time).toBe(SLOT_B)
  })

  it('C4B-P2 niciun slot comun → liniile numite, trimiterea blocată', async () => {
    renderSheet((at) => (at.toISOString() === SLOT_A ? ['Ciorbă'] : ['Omletă']))
    expect(slotButtons()).toHaveLength(0)
    const alert = screen.getByRole('alert')
    expect(alert.textContent).toMatch(/Ciorbă/)
    expect(alert.textContent).toMatch(/Omletă/)
    const send = screen.getByRole('button', { name: /trimite comanda/i })
    expect(send).toBeDisabled()
    await userEvent.type(screen.getByPlaceholderText('Ion Popescu'), 'Ana Pop')
    await userEvent.type(screen.getByPlaceholderText('07XX XXX XXX'), '0722000111')
    await userEvent.click(send)
    expect(createOrderMock).not.toHaveBeenCalled()
  })
})

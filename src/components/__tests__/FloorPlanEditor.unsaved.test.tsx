// FloorPlanEditor — ciorna hărții nu se pierde (lotul C5a). Harness-ul de mock
// e cel din FloorPlanEditor.save.test.tsx (supabase.rpc + lanț „thenable” gol).
//
//   C5A-FE1 „nesalvat" = ciorna diferă de harta salvată: la montare NU e
//        nesalvată (control pozitiv: `onDirtyChange(false)`, fără eticheta
//        „Modificări nesalvate", `beforeunload` NEoprit); după „+ Etaj" e
//        nesalvată (`onDirtyChange(true)`, eticheta apare, `beforeunload` cere
//        confirmarea browserului). La demontare, `onDirtyChange(false)`.
//        Mutații care pică: efectul `beforeunload` scos; `dirty` fix `false`;
//        cleanup-ul efectului de raportare scos.
//   C5A-FE2 salvare reușită → nu mai e nesalvată (eticheta dispare,
//        `beforeunload` liber, `onDirtyChange(false)`). Mutația care pică:
//        `setSavedJson(sentJson)` scos din handleSave (harta rămânea „nesalvată"
//        pe veci, iar panoul întreba degeaba).
//   C5A-FE3 salvare respinsă → ciorna rămâne (tot nesalvată, eroarea afișată),
//        iar reîncercarea trimite CIORNA (2 etaje), nu harta veche. Mutația care
//        pică: `setSavedJson` mutat înaintea ramurii `if (error)`.
//   C5A-FE4 RPC-ul ARUNCĂ (transport) → butonul revine pe „Salvează" (activ),
//        eroarea generică apare, ciorna rămâne nesalvată. Mutația care pică:
//        `try/finally` scos (butonul rămânea blocat pe „Se salvează...").
//   C5A-FE5 două click-uri în același act (înainte ca `disabled` să ajungă în
//        DOM) → UN singur RPC. Mutația care pică: garda `savingRef` scoasă.
//   C5A-FE6 o reîncărcare a listei de restaurante (alt `initialLayout`, aceeași
//        instanță) NU rescrie ciorna: rămâne nesalvată și salvarea trimite tot
//        cele 2 etaje ale ciornei. Mutația care pică: un efect care
//        resincronizează `floors` din `initialLayout`.
//   C5A-FE7 (recenzia CodeRabbit pe #416) salvat A, trimis B (RPC ținut în
//        zbor), apoi undo la A → NESALVAT cât RPC-ul e în zbor (panoul trebuie
//        să întrebe: succesul întârziat scrie B în restaurant) și tot nesalvat
//        după succes (ciorna A ≠ harta salvată B). Control pozitiv: undo la
//        harta salvată FĂRĂ salvare în curs → curat. Mutația care pică: `dirty`
//        comparat doar cu `savedJson` (fără `pendingJson`).
//   C5A-FE8 (recenzia CodeRabbit pe #416) cât dialogul de confirmare e
//        deschis (editorul rămâne montat dedesubt), Delete / Ctrl+Z / „r" NU
//        ating ciorna: masa selectată rămâne, ciorna rămâne nesalvată. Control
//        pozitiv: după închiderea dialogului, Ctrl+Z anulează și Delete șterge
//        masa. Mutația care pică: garda `[aria-modal="true"]` scoasă din
//        ascultătorul de tastatură.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { FloorLayout } from '../../lib/floorPlan'

const m = vi.hoisted(() => ({ rpc: vi.fn() }))

vi.mock('../../lib/supabase', () => {
  function chain() {
    const b: Record<string, unknown> = {}
    for (const k of ['select', 'eq', 'neq', 'not', 'in', 'order', 'gte', 'lte']) {
      b[k] = () => b
    }
    b.then = (
      onFulfilled: (v: { data: unknown[]; error: null }) => unknown,
      onRejected?: (e: unknown) => unknown,
    ) => Promise.resolve({ data: [], error: null }).then(onFulfilled, onRejected)
    return b
  }
  return { supabase: { from: () => chain(), rpc: m.rpc } }
})
vi.mock('../../hooks/useIsMobile', () => ({ useIsMobile: () => false }))

import FloorPlanEditor from '../FloorPlanEditor'
import { ConfirmRoot } from '../ui/ConfirmDialog'
import { confirm as confirmDialog } from '../ui/confirm'

const LAYOUT: FloorLayout = {
  floors: [
    {
      id: 'f1',
      name: 'Sala 1',
      tables: [
        {
          id: 't1',
          x: 100,
          y: 100,
          w: 80,
          h: 80,
          shape: 'round',
          label: '1',
          seats: 4,
          rotation: 0,
          status: 'free',
        },
      ],
      walls: [],
      decos: [],
      zones: [],
    },
  ],
  version: 1,
  savedAt: '2026-11-01T10:00:00.000Z',
}

// `true` = un ascultător a cerut confirmarea browserului la închidere.
function beforeUnloadBlocked(): boolean {
  const ev = new Event('beforeunload', { cancelable: true })
  window.dispatchEvent(ev)
  return ev.defaultPrevented
}
const UNSAVED = /Modificări nesalvate/
const lastDirty = (fn: ReturnType<typeof vi.fn>) => fn.mock.calls[fn.mock.calls.length - 1]?.[0]
const sentFloors = (call: number) =>
  (m.rpc.mock.calls[call][1] as { p_layout: FloorLayout }).p_layout.floors

beforeEach(() => {
  m.rpc.mockReset()
})

describe('FloorPlanEditor — modificări nesalvate (lotul C5a)', () => {
  it('C5A-FE1: montată = salvată; după o modificare e nesalvată și cere confirmare la închidere', async () => {
    const onDirty = vi.fn()
    const view = render(
      <FloorPlanEditor restaurantId="r1" initialLayout={LAYOUT} onSaved={vi.fn()} onDirtyChange={onDirty} />,
    )
    // Control pozitiv: nimic de pierdut la montare.
    expect(lastDirty(onDirty)).toBe(false)
    expect(screen.queryByText(UNSAVED)).toBeNull()
    expect(beforeUnloadBlocked()).toBe(false)

    await userEvent.setup().click(screen.getByRole('button', { name: '+ Etaj' }))
    expect(lastDirty(onDirty)).toBe(true)
    expect(screen.getByText(UNSAVED)).toBeInTheDocument()
    expect(beforeUnloadBlocked()).toBe(true)

    view.unmount()
    expect(lastDirty(onDirty)).toBe(false)
    expect(beforeUnloadBlocked()).toBe(false)
  })

  it('C5A-FE2: salvare reușită → nu mai e nesalvată', async () => {
    m.rpc.mockResolvedValue({ data: null, error: null })
    const onDirty = vi.fn()
    render(
      <FloorPlanEditor restaurantId="r1" initialLayout={LAYOUT} onSaved={vi.fn()} onDirtyChange={onDirty} />,
    )
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: '+ Etaj' }))
    expect(lastDirty(onDirty)).toBe(true)

    await user.click(screen.getByRole('button', { name: 'Salvează' }))
    await waitFor(() => expect(lastDirty(onDirty)).toBe(false))
    expect(screen.queryByText(UNSAVED)).toBeNull()
    expect(beforeUnloadBlocked()).toBe(false)
    expect(sentFloors(0)).toHaveLength(2)
  })

  it('C5A-FE3: salvare respinsă → ciorna rămâne, iar reîncercarea trimite ciorna', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    m.rpc.mockResolvedValue({ data: null, error: { message: 'boom' } })
    const onDirty = vi.fn()
    const onSaved = vi.fn()
    render(
      <FloorPlanEditor restaurantId="r1" initialLayout={LAYOUT} onSaved={onSaved} onDirtyChange={onDirty} />,
    )
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: '+ Etaj' }))
    await user.click(screen.getByRole('button', { name: 'Salvează' }))

    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(lastDirty(onDirty)).toBe(true)
    expect(screen.getByText(UNSAVED)).toBeInTheDocument()
    expect(beforeUnloadBlocked()).toBe(true)
    expect(onSaved).not.toHaveBeenCalled()

    // Reîncercarea, de data asta reușită, trimite tot cele 2 etaje.
    m.rpc.mockResolvedValue({ data: null, error: null })
    await user.click(screen.getByRole('button', { name: 'Salvează' }))
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1))
    expect(sentFloors(1)).toHaveLength(2)
    expect(lastDirty(onDirty)).toBe(false)
    errSpy.mockRestore()
  })

  it('C5A-FE4: RPC-ul aruncă → butonul se deblochează, ciorna rămâne', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    m.rpc.mockRejectedValue(new Error('Failed to fetch'))
    const onDirty = vi.fn()
    render(
      <FloorPlanEditor restaurantId="r1" initialLayout={LAYOUT} onSaved={vi.fn()} onDirtyChange={onDirty} />,
    )
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: '+ Etaj' }))
    await user.click(screen.getByRole('button', { name: 'Salvează' }))

    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Salvează' })).toBeEnabled()
    expect(lastDirty(onDirty)).toBe(true)
    errSpy.mockRestore()
  })

  it('C5A-FE5: două click-uri înainte de randare → un singur RPC', async () => {
    const gate: { release?: (v: { data: null; error: null }) => void } = {}
    m.rpc.mockReturnValue(
      new Promise<{ data: null; error: null }>((r) => {
        gate.release = r
      }),
    )
    render(<FloorPlanEditor restaurantId="r1" initialLayout={LAYOUT} onSaved={vi.fn()} />)
    const button = screen.getByRole('button', { name: 'Salvează' })
    act(() => {
      button.click()
      button.click()
    })
    expect(m.rpc).toHaveBeenCalledTimes(1)
    await act(async () => gate.release?.({ data: null, error: null }))
    expect(await screen.findByRole('button', { name: '✓ Salvat' })).toBeInTheDocument()
    expect(m.rpc).toHaveBeenCalledTimes(1)
  })

  it('C5A-FE6: o reîncărcare cu altă hartă inițială nu rescrie ciorna', async () => {
    m.rpc.mockResolvedValue({ data: null, error: null })
    const onDirty = vi.fn()
    const view = render(
      <FloorPlanEditor restaurantId="r1" initialLayout={LAYOUT} onSaved={vi.fn()} onDirtyChange={onDirty} />,
    )
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: '+ Etaj' }))

    const reloaded: FloorLayout = { ...LAYOUT, floors: [{ ...LAYOUT.floors[0], tables: [] }] }
    view.rerender(
      <FloorPlanEditor restaurantId="r1" initialLayout={reloaded} onSaved={vi.fn()} onDirtyChange={onDirty} />,
    )
    expect(lastDirty(onDirty)).toBe(true)
    expect(screen.getByText(UNSAVED)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Salvează' }))
    await waitFor(() => expect(m.rpc).toHaveBeenCalledTimes(1))
    expect(sentFloors(0)).toHaveLength(2)
    expect(sentFloors(0)[0].tables).toHaveLength(1)
  })

  it('C5A-FE7: undo la harta salvată cât salvarea altei hărți e în zbor → tot nesalvat', async () => {
    const gate: { release?: (v: { data: null; error: null }) => void } = {}
    m.rpc.mockReturnValue(
      new Promise<{ data: null; error: null }>((r) => {
        gate.release = r
      }),
    )
    const onDirty = vi.fn()
    const onSaved = vi.fn()
    const view = render(
      <FloorPlanEditor restaurantId="r1" initialLayout={LAYOUT} onSaved={onSaved} onDirtyChange={onDirty} />,
    )
    const table = view.container.querySelector('div[style*="left: 100px"][style*="top: 100px"]')
    expect(table).not.toBeNull()
    // Selectează masa (fără mutare) și o rotește: ciorna B.
    fireEvent.mouseDown(table as Element, { clientX: 120, clientY: 120 })
    fireEvent.mouseUp(table as Element)
    const rotate = () => fireEvent.keyDown(window, { key: 'r' })
    const undo = () => screen.getByRole('button', { name: 'Anulează ultima acțiune' })
    rotate()
    expect(lastDirty(onDirty)).toBe(true)

    // Control pozitiv: undo la harta salvată, fără salvare în curs → curat.
    await userEvent.setup().click(undo())
    expect(lastDirty(onDirty)).toBe(false)

    rotate()
    expect(lastDirty(onDirty)).toBe(true)
    act(() => {
      screen.getByRole('button', { name: 'Salvează' }).click()
    })
    expect(m.rpc).toHaveBeenCalledTimes(1)
    expect(sentFloors(0)[0].tables[0].rotation).toBe(45)
    // Undo la A cât B e încă în zbor: ieșirea trebuie păzită.
    act(() => {
      undo().click()
    })
    expect(lastDirty(onDirty)).toBe(true)
    expect(beforeUnloadBlocked()).toBe(true)

    // Succesul întârziat face din B harta salvată; ciorna A rămâne nesalvată.
    await act(async () => gate.release?.({ data: null, error: null }))
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1))
    expect(lastDirty(onDirty)).toBe(true)
    expect(screen.getByText(UNSAVED)).toBeInTheDocument()
  })

  it('C5A-FE8: cu dialogul de confirmare deschis, scurtăturile nu ating ciorna', async () => {
    const onDirty = vi.fn()
    const view = render(
      <>
        <ConfirmRoot />
        <FloorPlanEditor restaurantId="r1" initialLayout={LAYOUT} onSaved={vi.fn()} onDirtyChange={onDirty} />
      </>,
    )
    const tableEl = () => view.container.querySelector('div[style*="left: 100px"][style*="top: 100px"]')
    expect(tableEl()).not.toBeNull()
    fireEvent.mouseDown(tableEl() as Element, { clientX: 120, clientY: 120 })
    fireEvent.mouseUp(tableEl() as Element)
    fireEvent.keyDown(window, { key: 'r' })
    expect(lastDirty(onDirty)).toBe(true)

    let answer: boolean | undefined
    act(() => {
      void confirmDialog({ title: 'Ai modificări nesalvate pe harta sălii' }).then((v) => {
        answer = v
      })
    })
    const dialog = await screen.findByRole('dialog', { name: 'Ai modificări nesalvate pe harta sălii' })
    const inDialog = within(dialog).getAllByRole('button')[0]
    fireEvent.keyDown(inDialog, { key: 'Delete' })
    fireEvent.keyDown(inDialog, { key: 'z', ctrlKey: true })
    fireEvent.keyDown(window, { key: 'Backspace' })
    fireEvent.keyDown(window, { key: 'z', metaKey: true })
    // Masa e tot acolo, iar undo-ul nu a readus harta salvată.
    expect(tableEl()).not.toBeNull()
    expect(lastDirty(onDirty)).toBe(true)

    await userEvent.setup().click(within(dialog).getByRole('button', { name: 'Anulează' }))
    await waitFor(() => expect(answer).toBe(false))
    expect(screen.queryByRole('dialog')).toBeNull()

    // Control pozitiv: fără dialog, scurtăturile lucrează.
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
    expect(lastDirty(onDirty)).toBe(false)
    fireEvent.keyDown(window, { key: 'Delete' })
    expect(tableEl()).toBeNull()
    expect(lastDirty(onDirty)).toBe(true)
  })
})

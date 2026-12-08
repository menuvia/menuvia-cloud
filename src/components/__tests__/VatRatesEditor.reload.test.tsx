// VatRatesEditor — citirea, schimbarea restaurantului și salvarea pe rând
// (recenzia lotului C7c, a treia rundă). Editorul e montat pe TOATE secțiunile
// Setărilor (ascuns în afara „Comenzi & plăți”), deci două defecte vechi ale
// lui au devenit accesibile de oriunde. (Prefixele VK/VJ: verificate cu grep în
// src/, tests/, e2e/, supabase/, docs și CLAUDE.md, nefolosite înainte.)
//
//   VK1  alt restaurant în ACEEAȘI instanță, cu citirea PICATĂ: eroarea, cu
//        „Reîncearcă”, ÎN LOCUL rândurilor — nicio cotă a restaurantului
//        anterior pe ecran, deci nimic de salvat sub cel nou. Control pozitiv:
//        „Reîncearcă” aduce cotele LUI, iar o salvare scrie în el datele lui.
//        Mutația care pică: `load()` de dinainte (păstra datele pe eșec).
//   VK2  răspunsul ÎNTÂRZIAT al restaurantului anterior sosește după al celui
//        nou: ignorat, iar salvarea unui rând scrie în r2 eticheta lui r2, nu
//        pe a lui r1. Control pozitiv: cotele lui r2 sunt pe ecran înainte.
//        Mutația care pică: `load()` fără generație (ultimul răspuns câștiga).
//   VK3  demontarea (alt restaurant în Setări = instanță nouă, `key`) raportează
//        `false` în paza de ieșire. Control pozitiv: un rând modificat a
//        raportat `true` înainte. Mutația care pică: efectul de demontare scos.
//   VK4  presetul aplicat, dar recitirea picată: eroarea, nu cotele de dinaintea
//        presetului afișate ca actuale. Mutația care pică: recitirea care păstra
//        datele vechi (cu toast-ul „Reîncarcă pagina”).
//   (VK5 — `key={restaurant.id}` din SettingsTab — e în SettingsTabSave.test.tsx.)
//   VJ1  salvarea grupei 1 nu atinge modificarea nesalvată din grupa 2: textul
//        rămâne, la fel „Modificări nesalvate” și paza (`true`), fără o
//        recitire completă; grupa 1 arată rândul STOCAT întors de server (10
//        pentru 9.999, `numeric(5,2)`) — controlul pozitiv că rândul s-a
//        refăcut. Mutațiile care pică: `await load()` la finalul salvării
//        (ștergea grupa 2 și paza) și rândul salvat nerefăcut (rămânea
//        „nesalvat”).
//   VJ2  două rânduri salvate deodată: fiecare își ține „Salvez...”
//        (dezactivat) până la răspunsul LUI. Mutația care pică: o singură grupă
//        „în salvare” (al doilea clic reactiva primul buton — a doua trimitere).
//   VJ3  ce se tastează în rând CÂT durează salvarea rămâne, nesalvat și în
//        pază; salvarea următoare trimite textul nou. Mutația care pică: rândul
//        înlocuit necondiționat cu cel stocat (textul nou dispărea).
//   VJ4  presetul și salvările pe rând se exclud (recenzia CodeRabbit pe #415):
//        cât o salvare e în drum, „Aplică cotele legale” e dezactivat (altfel
//        recitirea presetului arăta 11, iar salvarea întârziată scria 9 — și
//        garda de generație îi arunca rezultatul, fără „nesalvat”); din
//        momentul în care presetul a pornit (inclusiv cu dialogul deschis),
//        „Salvează” pe rând nu mai trimite nimic. Mutațiile care pică: butonul
//        presetului activ cu o salvare în drum, sau garda `presetRef` scoasă
//        din `save` (rândul pleca peste preset). Control pozitiv: după
//        răspunsul salvării presetul redevine activ, iar după preset rândurile
//        arată cotele recitite și nimic n-a plecat pe rând.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import type { VatRate } from '../../lib/vat'

type VatFields = Partial<Pick<VatRate, 'rate_percent' | 'label' | 'description' | 'is_active'>>

const h = vi.hoisted(() => ({
  rpc: vi.fn(),
  fetchVatRates: vi.fn<(restaurantId: string) => Promise<VatRate[]>>(),
  updateVatRate:
    vi.fn<(restaurantId: string, group: number, fields: VatFields) => Promise<VatRate>>(),
  confirm: vi.fn<() => Promise<boolean>>(),
}))
vi.mock('../../lib/supabase', () => ({ supabase: { rpc: h.rpc } }))
vi.mock('../../lib/vat', () => ({
  fetchVatRates: h.fetchVatRates,
  updateVatRate: h.updateVatRate,
}))
vi.mock('../ui/confirm', () => ({ confirm: h.confirm }))

import VatRatesEditor from '../VatRatesEditor'
import { ToastContext, type ToastApi } from '../ui/useToast'

const toast: ToastApi = {
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
  dismiss: vi.fn(),
}

function withToast(children: ReactNode) {
  return <ToastContext.Provider value={toast}>{children}</ToastContext.Provider>
}

// Etichete distincte pe restaurant: „Alfa N” = r1, „Beta N” = r2.
const LEGAL = [11, 21, 11, 0]
function row(restaurantId: 'r1' | 'r2', group: number, over: Partial<VatRate> = {}): VatRate {
  return {
    restaurant_id: restaurantId,
    vat_group: group,
    rate_percent: LEGAL[group - 1]!,
    label: `${restaurantId === 'r1' ? 'Alfa' : 'Beta'} ${group}`,
    description: null,
    is_active: true,
    updated_at: '2026-10-01T00:00:00Z',
    ...over,
  }
}
const ALFA = [1, 2, 3, 4].map((g) => row('r1', g))
const BETA = [1, 2, 3, 4].map((g) => row('r2', g))

const LOAD_ERROR = 'Cotele TVA nu s-au putut încărca.'
// O eroare a serverului care nu e de rețea, de drepturi sau românească.
const serverError = () => Object.assign(new Error('internal error'), { code: 'XX000' })

function deferred<T>() {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

// Câmpul de cotă al grupei (în ordinea grupelor; etichetele nu sunt legate).
const rateInput = (group: number) => screen.getAllByRole('spinbutton')[group - 1]!

beforeEach(() => {
  vi.clearAllMocks()
  h.fetchVatRates.mockReset()
  h.updateVatRate.mockReset()
})

describe('VatRatesEditor — schimbarea restaurantului (recenzia lotului C7c)', () => {
  it('VK1: citirea picată a restaurantului nou → eroarea, nu cotele celui vechi', async () => {
    h.fetchVatRates.mockImplementation((id) =>
      id === 'r1' ? Promise.resolve(ALFA) : Promise.reject(serverError()),
    )
    const user = userEvent.setup()
    const { rerender } = render(withToast(<VatRatesEditor restaurantId="r1" />))
    expect(await screen.findByDisplayValue('Alfa 1')).toBeInTheDocument()

    rerender(withToast(<VatRatesEditor restaurantId="r2" />))
    expect(await screen.findByText(LOAD_ERROR)).toBeInTheDocument()
    expect(screen.queryByDisplayValue('Alfa 1')).not.toBeInTheDocument()
    expect(screen.queryAllByRole('spinbutton')).toHaveLength(0)
    expect(screen.queryAllByRole('textbox')).toHaveLength(0)
    expect(screen.queryByRole('button', { name: 'Salvează' })).not.toBeInTheDocument()

    // Control pozitiv: „Reîncearcă” recitește r2 și arată cotele LUI.
    h.fetchVatRates.mockImplementation((id) => Promise.resolve(id === 'r2' ? BETA : ALFA))
    await user.click(screen.getByRole('button', { name: 'Reîncearcă' }))
    expect(await screen.findByDisplayValue('Beta 1')).toBeInTheDocument()
    expect(h.fetchVatRates).toHaveBeenLastCalledWith('r2')
    h.updateVatRate.mockResolvedValue(row('r2', 1, { label: 'Beta 1 nou' }))
    await user.type(screen.getByDisplayValue('Beta 1'), ' nou')
    await user.click(screen.getByRole('button', { name: 'Salvează' }))
    await waitFor(() =>
      expect(h.updateVatRate).toHaveBeenCalledWith('r2', 1, {
        rate_percent: 11,
        label: 'Beta 1 nou',
        description: null,
      }),
    )
  })

  it('VK2: răspunsul întârziat al restaurantului anterior e ignorat; salvarea scrie datele lui r2', async () => {
    const slowAlfa = deferred<VatRate[]>()
    h.fetchVatRates.mockImplementation((id) =>
      id === 'r1' ? slowAlfa.promise : Promise.resolve(BETA),
    )
    const user = userEvent.setup()
    const { rerender } = render(withToast(<VatRatesEditor restaurantId="r1" />))
    rerender(withToast(<VatRatesEditor restaurantId="r2" />))
    // Control pozitiv: cotele lui r2 sunt pe ecran înainte de răspunsul întârziat.
    expect(await screen.findByDisplayValue('Beta 1')).toBeInTheDocument()

    await act(async () => {
      slowAlfa.resolve(ALFA)
    })
    expect(screen.queryByDisplayValue('Alfa 1')).not.toBeInTheDocument()
    expect(screen.getByDisplayValue('Beta 1')).toBeInTheDocument()

    h.updateVatRate.mockResolvedValue(row('r2', 1, { rate_percent: 12 }))
    fireEvent.change(rateInput(1), { target: { value: '12' } })
    await user.click(screen.getByRole('button', { name: 'Salvează' }))
    await waitFor(() => expect(h.updateVatRate).toHaveBeenCalledTimes(1))
    expect(h.updateVatRate).toHaveBeenCalledWith('r2', 1, {
      rate_percent: 12,
      label: 'Beta 1',
      description: null,
    })
  })

  it('VK3: la demontare paza de ieșire primește `false`', async () => {
    h.fetchVatRates.mockResolvedValue(ALFA)
    const onDirtyChange = vi.fn()
    const user = userEvent.setup()
    const { unmount } = render(
      withToast(<VatRatesEditor restaurantId="r1" onDirtyChange={onDirtyChange} />),
    )
    await user.type(await screen.findByDisplayValue('Alfa 2'), ' nou')
    expect(onDirtyChange).toHaveBeenLastCalledWith(true)
    unmount()
    expect(onDirtyChange).toHaveBeenLastCalledWith(false)
  })

  it('VK4: presetul aplicat, recitirea picată → eroarea, nu cotele de dinainte', async () => {
    h.fetchVatRates.mockResolvedValueOnce(ALFA).mockRejectedValueOnce(serverError())
    h.confirm.mockResolvedValue(true)
    h.rpc.mockResolvedValue({
      data: { status: 'success', preset: 'ro_l141_2025', rates_applied: 4 },
      error: null,
    })
    const user = userEvent.setup()
    render(withToast(<VatRatesEditor restaurantId="r1" />))
    await user.click(await screen.findByRole('button', { name: 'Aplică cotele legale' }))

    expect(await screen.findByText(LOAD_ERROR)).toBeInTheDocument()
    expect(toast.success).toHaveBeenCalledWith(expect.stringContaining('4 grupe'))
    expect(screen.queryByDisplayValue('Alfa 1')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Reîncearcă' })).toBeInTheDocument()
  })
})

describe('VatRatesEditor — salvarea pe rând (recenzia lotului C7c)', () => {
  it('VJ1: salvarea grupei 1 păstrează modificarea nesalvată din grupa 2 și paza', async () => {
    h.fetchVatRates.mockResolvedValue(ALFA)
    // Serverul întoarce rândul STOCAT: `numeric(5,2)` face din 9.999 un 10.
    h.updateVatRate.mockResolvedValue(row('r1', 1, { rate_percent: 10 }))
    const onDirtyChange = vi.fn()
    const user = userEvent.setup()
    render(withToast(<VatRatesEditor restaurantId="r1" onDirtyChange={onDirtyChange} />))
    await user.type(await screen.findByDisplayValue('Alfa 2'), ' nesalvat')
    fireEvent.change(rateInput(1), { target: { value: '9.999' } })
    expect(screen.getAllByText('Modificări nesalvate')).toHaveLength(2)

    // Butoanele „Salvează” sunt în ordinea grupelor: primul e al grupei 1.
    await user.click(screen.getAllByRole('button', { name: 'Salvează' })[0]!)
    await waitFor(() => expect(rateInput(1)).toHaveValue(10))
    expect(h.updateVatRate).toHaveBeenCalledTimes(1)
    expect(h.updateVatRate).toHaveBeenCalledWith('r1', 1, {
      rate_percent: 9.999,
      label: 'Alfa 1',
      description: null,
    })
    // Grupa 2: textul tastat, marcajul și paza rămân.
    expect(screen.getByDisplayValue('Alfa 2 nesalvat')).toBeInTheDocument()
    expect(screen.getAllByText('Modificări nesalvate')).toHaveLength(1)
    expect(onDirtyChange).toHaveBeenLastCalledWith(true)
    // Nicio recitire completă (ea reconstruia toată harta de editare).
    expect(h.fetchVatRates).toHaveBeenCalledTimes(1)
  })

  it('VJ2: două rânduri salvate deodată își țin fiecare starea „Salvez...”', async () => {
    h.fetchVatRates.mockResolvedValue(ALFA)
    const save1 = deferred<VatRate>()
    const save2 = deferred<VatRate>()
    h.updateVatRate.mockImplementation((_id, group) =>
      group === 1 ? save1.promise : save2.promise,
    )
    const user = userEvent.setup()
    render(withToast(<VatRatesEditor restaurantId="r1" />))
    await user.type(await screen.findByDisplayValue('Alfa 1'), ' x')
    await user.type(screen.getByDisplayValue('Alfa 2'), ' y')

    const [save1Btn, save2Btn] = screen.getAllByRole('button', { name: 'Salvează' })
    await user.click(save1Btn)
    await user.click(save2Btn)
    expect(screen.getAllByRole('button', { name: 'Salvez...' })).toHaveLength(2)

    await act(async () => {
      save2.resolve(row('r1', 2, { label: 'Alfa 2 y' }))
    })
    // Grupa 1 e încă în drum: tot „Salvez...” și dezactivat (fără a doua trimitere).
    expect(screen.getByRole('button', { name: 'Salvez...' })).toBeDisabled()
    expect(h.updateVatRate).toHaveBeenCalledTimes(2)

    await act(async () => {
      save1.resolve(row('r1', 1, { label: 'Alfa 1 x' }))
    })
    expect(screen.queryByText('Modificări nesalvate')).not.toBeInTheDocument()
    expect(screen.getByDisplayValue('Alfa 1 x')).toBeInTheDocument()
    expect(screen.getByDisplayValue('Alfa 2 y')).toBeInTheDocument()
  })

  it('VJ3: ce se tastează cât durează salvarea rămâne nesalvat și în pază', async () => {
    h.fetchVatRates.mockResolvedValue(ALFA)
    const firstSave = deferred<VatRate>()
    h.updateVatRate.mockReturnValueOnce(firstSave.promise)
    const onDirtyChange = vi.fn()
    const user = userEvent.setup()
    render(withToast(<VatRatesEditor restaurantId="r1" onDirtyChange={onDirtyChange} />))
    const label1 = await screen.findByDisplayValue('Alfa 1')
    await user.type(label1, ' x')
    await user.click(screen.getByRole('button', { name: 'Salvează' }))
    await user.type(label1, 'y')

    await act(async () => {
      firstSave.resolve(row('r1', 1, { label: 'Alfa 1 x' }))
    })
    expect(screen.getByDisplayValue('Alfa 1 xy')).toBeInTheDocument()
    expect(screen.getByText('Modificări nesalvate')).toBeInTheDocument()
    expect(onDirtyChange).toHaveBeenLastCalledWith(true)

    // Control pozitiv: salvarea următoare trimite textul nou.
    h.updateVatRate.mockResolvedValueOnce(row('r1', 1, { label: 'Alfa 1 xy' }))
    await user.click(screen.getByRole('button', { name: 'Salvează' }))
    await waitFor(() => expect(h.updateVatRate).toHaveBeenCalledTimes(2))
    expect(h.updateVatRate).toHaveBeenLastCalledWith('r1', 1, {
      rate_percent: 11,
      label: 'Alfa 1 xy',
      description: null,
    })
    await waitFor(() => expect(screen.queryByText('Modificări nesalvate')).not.toBeInTheDocument())
    expect(onDirtyChange).toHaveBeenLastCalledWith(false)
  })
})

describe('VatRatesEditor — presetul și salvările pe rând (recenzia CodeRabbit pe #415)', () => {
  it('VJ4: presetul nu pornește peste o salvare în drum, iar rândurile nu se salvează peste preset', async () => {
    h.fetchVatRates.mockResolvedValue(ALFA)
    const rowSave = deferred<VatRate>()
    h.updateVatRate.mockReturnValueOnce(rowSave.promise)
    const user = userEvent.setup()
    render(withToast(<VatRatesEditor restaurantId="r1" />))
    await screen.findByDisplayValue('Alfa 1')
    const presetBtn = () => screen.getByRole('button', { name: 'Aplică cotele legale' })

    fireEvent.change(rateInput(1), { target: { value: '9' } })
    await user.click(screen.getByRole('button', { name: 'Salvează' }))
    expect(presetBtn()).toBeDisabled()
    expect(h.confirm).not.toHaveBeenCalled()

    // Control pozitiv: răspunsul salvării reactivează presetul.
    await act(async () => {
      rowSave.resolve(row('r1', 1, { rate_percent: 9 }))
    })
    expect(presetBtn()).toBeEnabled()

    // Presetul pornit: cu dialogul încă deschis, un rând modificat nu pleacă.
    const dialog = deferred<boolean>()
    h.confirm.mockReturnValueOnce(dialog.promise)
    const rpc = deferred<{ data: unknown; error: null }>()
    h.rpc.mockReturnValueOnce(rpc.promise)
    await user.click(presetBtn())
    fireEvent.change(rateInput(2), { target: { value: '19' } })
    await user.click(screen.getByRole('button', { name: 'Salvează' }))
    expect(h.updateVatRate).toHaveBeenCalledTimes(1)

    await act(async () => {
      dialog.resolve(true)
    })
    // Presetul în lucru: „Salvează” pe rând e și dezactivat.
    expect(screen.getByRole('button', { name: 'Salvează' })).toBeDisabled()

    await act(async () => {
      rpc.resolve({
        data: { status: 'success', preset: 'ro_l141_2025', rates_applied: 4 },
        error: null,
      })
    })
    await waitFor(() => expect(h.fetchVatRates).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(rateInput(1)).toHaveValue(11))
    expect(h.updateVatRate).toHaveBeenCalledTimes(1)
    expect(presetBtn()).toBeEnabled()
  })
})

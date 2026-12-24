// StaffReservationSheet — rezervarea la telefon / walk-in a personalului
// (lotul C2e, mig 340). Partea pură e în src/lib/__tests__/staffReservation.test.ts.
//   SRS1  telefonul gol pleacă NULL (serverul scrie santinela), sursa `phone`,
//         ora în fusul localului, cheia de idempotență; succesul anunță și
//         închide. CONTROL POZITIV pentru SRS2/SRS4.
//   SRS2  refuzul serverului cu hint (`table_unavailable`) se afișează TRADUS,
//         în română textul ecranului (hint-ul are prioritate), iar reîncercarea
//         trimite ACEEAȘI cheie (dublu-tap / răspuns pierdut → același rând).
//         [PICĂ: cheie nouă la fiecare trimitere; hint-ul scos din `hints`]
//   SRS3  walk-in: fără zi/oră în formular, nume opțional, `p_starts_at` null,
//         butonul „Așază clienții”.
//   SRS4  în engleză: hint-ul tradus, fără mesajul românesc al serverului.
//   SRS5  un telefon invalid oprește trimiterea local (nicio cerere), cu
//         mesajul formularului; un telefon național devine E.164.
//   SRS6  după un eșec, personalul SCHIMBĂ ora → cheie NOUĂ (altfel serverul
//         întoarce rândul vechi cu `already` și ecranul confirmă ora greșită).
//         [PICĂ: o cheie per formular deschis]
//   SRS7  cu cererea în zbor (agățată — supabase-js n-are timeout), foaia SE
//         închide pe toate căile: butonul e activ, iar butonul, fundalul și
//         Escape cheamă `onClose`. După demontare, răspunsul întârziat NU mai
//         cheamă `onCreated` (ar închide o foaie redeschisă între timp).
//         CONTROL POZITIV: SRS1 — pe foaia montată succesul cheamă `onCreated`.
//         [PICĂ: blocarea închiderii pe `busy` (buton `disabled`, `requestClose`
//         condiționat); garda `mountedRef` scoasă din `submit`]
//   SRS8  răspuns pierdut → foaia închisă → REDESCHISĂ cu aceleași date
//         (walk-in fără nume / masă) trimite ACEEAȘI cheie (cheia nu moare cu
//         instanța); după un SUCCES, următorul walk-in identic primește cheie
//         NOUĂ (CONTROL POZITIV — altfel serverul l-ar deduplica tăcut).
//         [PICĂ: cheia ținută într-un `useRef` al foii]
//   SRS9  foaia închisă în zbor → REDESCHISĂ → cererea veche REUȘEȘTE (nevăzut)
//         → retrimiterea din foaia nouă cu aceleași date pleacă cu ACEEAȘI
//         cheie (serverul întoarce rândul existent, `already` — o singură
//         rezervare); abia succesul văzut eliberează cheia (CONTROL POZITIV:
//         walk-in-ul următor are cheie nouă).
//         [PICĂ: `settleStaffAttempt` chemat înaintea gărzii `mountedRef`
//         (comportamentul de pe 35f277b8)]
//         Rândul `already` cere acum „Același grup — gata” (vezi SRS10).
//   SRS10 succes nevăzut → ALT grup de 2 intră cu valorile implicite (amprenta
//         walk-in n-are oră) → aceeași cheie → serverul dă rândul primului grup
//         cu `already`: foaia NU anunță „Walk-in adăugat” și NU cheamă
//         `onCreated`, ci întreabă; „Alt grup — adaugă” eliberează cheia și
//         retrimite cu cheie NOUĂ (al doilea rând). CONTROL POZITIV: SRS1 —
//         `already:false` e succes direct, fără întrebare.
//         [PICĂ: `already` tratat ca succes obișnuit (ramura `created.already`
//         scoasă din `submit`, comportamentul de pe 5a88cc2) — rândul primului
//         grup confirmat tăcut, al doilea grup fără rând]
//   SRS11 cererea A agățată → foaia închisă → ceasul sare peste TTL (11 min) →
//         foaia redeschisă cu aceleași date retrimite ACEEAȘI cheie (A poate fi
//         comisă oricând; cheie nouă = a doua rezervare fără panoul `already`).
//         CONTROL POZITIV: după ce A primește răspuns (nevăzut) și trec încă
//         10 min fără nimic în zbor, walk-in-ul următor are cheie NOUĂ.
//         [PICĂ: TTL măsurat de la ultima trimitere, fără `inFlight` /
//         `releaseStaffAttempt` în `finally` (comportamentul de pe 7ebaa71c)]
//   SRS12 cererea A (walk-in implicit) agățată → foaia închisă → walk-in B cu
//         ALTE date (nume + 6 persoane) reușește VĂZUT → foaia redeschisă cu
//         datele lui A retrimite CHEIA INIȚIALĂ a lui A (A poate fi comisă
//         oricând; cheie nouă = duplicat). CONTROL POZITIV: B a plecat cu cheia
//         LUI, distinctă de a lui A. [PICĂ: un singur slot per (restaurant,
//         sursă) — B înlocuia cheia lui A (comportamentul de pe 376f5bba)]
//   SRS13 cu decizia `already` deschisă, trimiterea OBIȘNUITĂ nu mai există
//         (altfel ar șterge decizia și, peste TTL, ar pleca cu cheie nouă → al
//         doilea rând pentru ACELAȘI grup): nicio cerere nouă. CONTROL POZITIV:
//         „Alt grup — adaugă” rămâne calea explicită și pleacă cu cheie NOUĂ.
//         [PICĂ: butonul de trimitere randat / activ cât `dup` e deschis
//         (comportamentul de pe 056b5bce)]
//   SRS14 cu decizia deschisă, câmpurile sunt BLOCATE (2 → 6 persoane s-ar
//         pierde tăcut la „Același grup — gata”). CONTROL POZITIV: înainte de
//         decizie și după „Alt grup — adaugă” (eșuat) câmpurile sunt editabile.
//         [PICĂ: fără `disabled` pe `fieldset` (comportamentul de pe 056b5bce)]
//   SRS15 cât cererea e în zbor, câmpurile sunt BLOCATE (altfel „Același grup”
//         confirma valori care n-au fost trimise niciodată); închiderea foii
//         rămâne liberă. CONTROL POZITIV: după un refuz câmpurile se
//         deblochează, cu valorile păstrate, iar retrimiterea le duce.
//         [PICĂ: `disabled` doar pe `dup`]
//   SRS16 cât cererea e în zbor, singurul control activ e „Închide”: Tab și
//         Shift+Tab rămân în foaie. [PICĂ: `FocusTrap` care numără controalele
//         dezactivate prin `<fieldset>`]
import { Suspense, type ReactNode } from 'react'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

const h = vi.hoisted(() => ({
  calls: [] as Record<string, unknown>[],
  results: [] as { data: unknown; error: null | { message: string; hint?: string; code?: string } }[],
  toast: [] as string[],
  pending: null as null | Promise<unknown>,
}))

vi.mock('../ui/useToast', () => {
  const api = {
    success: (m: string) => h.toast.push(m),
    error: () => {},
    warning: () => {},
    info: () => {},
    dismiss: () => {},
  }
  return { useToast: () => api }
})
vi.mock('../../lib/supabase', () => ({
  supabase: {
    rpc: async (_fn: string, args: Record<string, unknown>) => {
      h.calls.push(args)
      if (h.pending) return h.pending
      return h.results.shift() ?? { data: { ok: true, already: false, id: 'new-1', status: 'confirmed' }, error: null }
    },
  },
}))

import StaffReservationSheet from '../StaffReservationSheet'
import { STAFF_ATTEMPT_TTL_MS, resetStaffAttempts } from '../../lib/staffReservation'
import { preloadNamespace } from '../../i18n/core'
import { reservationsNs } from '../../i18n/ns/reservations'
import { commonNs } from '../../i18n/ns/common'
import { UiLangScope } from '../../i18n/UiLangContext'
import type { StaffLang } from '../../i18n/langs'

beforeAll(async () => {
  await Promise.all([preloadNamespace(reservationsNs, 'en'), preloadNamespace(commonNs, 'en')])
})

beforeEach(() => {
  h.calls = []
  h.results = []
  h.toast = []
  h.pending = null
  resetStaffAttempts()
})

const TABLES = [{ id: 't1', name: 'Masa 1', seats: 4 }]

function sheet(source: 'phone' | 'walk_in', lang: StaffLang | null = null, onCreated = vi.fn(), onClose = vi.fn()) {
  const node: ReactNode = (
    <Suspense fallback={null}>
      <StaffReservationSheet
        restaurantId="rest-1"
        timeZone="Europe/Bucharest"
        source={source}
        tables={TABLES}
        onClose={onClose}
        onCreated={onCreated}
      />
    </Suspense>
  )
  render(lang ? <UiLangScope lang={lang}>{node}</UiLangScope> : node)
  return { onCreated, onClose }
}

describe('StaffReservationSheet', () => {
  it('SRS1 telefon gol → NULL, sursa phone, ora locală, cheie', async () => {
    const user = userEvent.setup()
    const { onCreated } = sheet('phone')
    await user.type(await screen.findByLabelText('Nume client'), 'Ana Pop')
    // Câmpurile date/time: valoarea completă, ca un selector nativ.
    fireEvent.change(screen.getByLabelText('Ziua'), { target: { value: '2026-10-25' } })
    fireEvent.change(screen.getByLabelText('Ora'), { target: { value: '20:00' } })
    await user.selectOptions(screen.getByLabelText('Masa'), 't1')
    await user.click(screen.getByRole('button', { name: 'Salvează rezervarea' }))
    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1))
    expect(h.calls).toHaveLength(1)
    const args = h.calls[0]!
    expect(args.p_customer_phone).toBeNull()
    expect(args.p_source).toBe('phone')
    expect(args.p_customer_name).toBe('Ana Pop')
    expect(args.p_starts_at).toBe('2026-10-25T18:00:00.000Z')
    expect(args.p_table_id).toBe('t1')
    // Parametrul RPC e `uuid`: orice altă formă = 22P02 la fiecare apel.
    expect(String(args.p_idempotency_key)).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    )
    expect(h.toast).toEqual(['Rezervare adăugată'])
  })

  it('SRS2 refuzul tradus; reîncercarea păstrează cheia', async () => {
    const user = userEvent.setup()
    h.results = [{ data: null, error: { message: 'Masa aleasă nu mai este disponibilă', hint: 'table_unavailable', code: '23514' } }]
    const { onCreated } = sheet('phone')
    await user.type(await screen.findByLabelText('Nume client'), 'Ion')
    const btn = screen.getByRole('button', { name: 'Salvează rezervarea' })
    await user.click(btn)
    expect(await screen.findByRole('alert')).toHaveTextContent('Masa aleasă e deja rezervată în acest interval.')
    expect(onCreated).not.toHaveBeenCalled()
    await user.click(btn)
    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1))
    expect(h.calls).toHaveLength(2)
    expect(h.calls[1]!.p_idempotency_key).toBe(h.calls[0]!.p_idempotency_key)
  })

  it('SRS3 walk-in: fără zi/oră, nume opțional', async () => {
    const user = userEvent.setup()
    const { onCreated } = sheet('walk_in')
    expect(await screen.findByText('Clienții sunt așezați acum.')).toBeInTheDocument()
    expect(screen.queryByLabelText('Ziua')).toBeNull()
    expect(screen.queryByLabelText('Ora')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Așază clienții' }))
    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1))
    expect(h.calls[0]!.p_source).toBe('walk_in')
    expect(h.calls[0]!.p_starts_at).toBeNull()
    expect(h.calls[0]!.p_customer_name).toBe('')
    expect(h.toast).toEqual(['Walk-in adăugat'])
  })

  it('SRS4 în engleză: hint-ul tradus, fără textul serverului', async () => {
    const user = userEvent.setup()
    h.results = [{ data: null, error: { message: 'Masa aleasă nu mai este disponibilă', hint: 'table_unavailable', code: '23514' } }]
    sheet('phone', 'en')
    await user.type(await screen.findByLabelText('Guest name'), 'Ann')
    await user.click(screen.getByRole('button', { name: 'Save reservation' }))
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('The chosen table is already booked for this time.')
    expect(alert.textContent).not.toMatch(/Masa/)
  })

  it('SRS5 telefon invalid → oprit local; național → E.164', async () => {
    const user = userEvent.setup()
    sheet('phone')
    await user.type(await screen.findByLabelText('Nume client'), 'Ion')
    const phone = screen.getByLabelText('Telefon')
    await user.type(phone, '12')
    await user.click(screen.getByRole('button', { name: 'Salvează rezervarea' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Telefonul nu pare valid pentru țara aleasă.')
    expect(h.calls).toHaveLength(0)
    await user.clear(phone)
    await user.type(phone, '0722 123 456')
    await user.click(screen.getByRole('button', { name: 'Salvează rezervarea' }))
    await waitFor(() => expect(h.calls).toHaveLength(1))
    expect(h.calls[0]!.p_customer_phone).toBe('+40722123456')
  })

  it('SRS6 ora schimbată după un eșec → cheie nouă', async () => {
    const user = userEvent.setup()
    h.results = [{ data: null, error: { message: 'Failed to fetch' } }]
    const { onCreated } = sheet('phone')
    await user.type(await screen.findByLabelText('Nume client'), 'Ion')
    fireEvent.change(screen.getByLabelText('Ziua'), { target: { value: '2026-10-25' } })
    fireEvent.change(screen.getByLabelText('Ora'), { target: { value: '20:00' } })
    const btn = screen.getByRole('button', { name: 'Salvează rezervarea' })
    await user.click(btn)
    await screen.findByRole('alert')
    fireEvent.change(screen.getByLabelText('Ora'), { target: { value: '21:00' } })
    await user.click(btn)
    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1))
    expect(h.calls).toHaveLength(2)
    expect(h.calls[1]!.p_starts_at).toBe('2026-10-25T19:00:00.000Z')
    expect(h.calls[1]!.p_idempotency_key).not.toBe(h.calls[0]!.p_idempotency_key)
  })

  it('SRS7 foaia se închide și cu cererea în zbor; răspunsul târziu nu mai anunță', async () => {
    const user = userEvent.setup()
    let resolve: (v: unknown) => void = () => {}
    h.pending = new Promise((r) => {
      resolve = r
    })
    const { onClose, onCreated } = sheet('walk_in')
    await user.click(await screen.findByRole('button', { name: 'Așază clienții' }))
    await waitFor(() => expect(h.calls).toHaveLength(1))
    const close = screen.getByRole('button', { name: 'Închide' })
    expect(close).not.toBeDisabled()
    fireEvent.click(close)
    expect(onClose).toHaveBeenCalledTimes(1)
    // Fundalul = părintele dialogului.
    fireEvent.click(screen.getByRole('dialog').parentElement!)
    expect(onClose).toHaveBeenCalledTimes(2)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(3)
    // Părintele demontează foaia; răspunsul vine abia apoi.
    cleanup()
    h.pending = null
    resolve({ data: { ok: true, already: false, id: 'w1', status: 'seated' }, error: null })
    await new Promise((r) => setTimeout(r, 0))
    await new Promise((r) => setTimeout(r, 0))
    expect(onCreated).not.toHaveBeenCalled()
  })

  it('SRS8 redeschisă după un răspuns pierdut → aceeași cheie; după succes → cheie nouă', async () => {
    const user = userEvent.setup()
    h.results = [{ data: null, error: { message: 'Failed to fetch' } }]
    const first = sheet('walk_in')
    await user.click(await screen.findByRole('button', { name: 'Așază clienții' }))
    await screen.findByRole('alert')
    expect(first.onCreated).not.toHaveBeenCalled()
    cleanup()
    // Foaia redeschisă, aceleași date (walk-in gol).
    const second = sheet('walk_in')
    await user.click(await screen.findByRole('button', { name: 'Așază clienții' }))
    await waitFor(() => expect(second.onCreated).toHaveBeenCalledTimes(1))
    expect(h.calls).toHaveLength(2)
    expect(h.calls[1]!.p_idempotency_key).toBe(h.calls[0]!.p_idempotency_key)
    cleanup()
    // CONTROL POZITIV: următorul walk-in legitim, după succes, are cheie nouă.
    const third = sheet('walk_in')
    await user.click(await screen.findByRole('button', { name: 'Așază clienții' }))
    await waitFor(() => expect(third.onCreated).toHaveBeenCalledTimes(1))
    expect(h.calls).toHaveLength(3)
    expect(h.calls[2]!.p_idempotency_key).not.toBe(h.calls[1]!.p_idempotency_key)
  })

  it('SRS9 succes nevăzut după redeschidere → retrimiterea păstrează cheia', async () => {
    const user = userEvent.setup()
    let resolve: (v: unknown) => void = () => {}
    h.pending = new Promise((r) => {
      resolve = r
    })
    sheet('walk_in')
    await user.click(await screen.findByRole('button', { name: 'Așază clienții' }))
    await waitFor(() => expect(h.calls).toHaveLength(1))
    // Foaia A se închide în zbor; foaia B se deschide.
    cleanup()
    const second = sheet('walk_in')
    await screen.findByRole('button', { name: 'Așază clienții' })
    // Cererea lui A reușește ACUM, nevăzută de nicio foaie montată.
    h.pending = null
    resolve({ data: { ok: true, already: false, id: 'w1', status: 'seated' }, error: null })
    await new Promise((r) => setTimeout(r, 0))
    await new Promise((r) => setTimeout(r, 0))
    // B retrimite aceleași date → aceeași cheie → serverul dă rândul existent.
    h.results = [{ data: { ok: true, already: true, id: 'w1', status: 'seated' }, error: null }]
    await user.click(screen.getByRole('button', { name: 'Așază clienții' }))
    // `already` pe o trimitere văzută cere decizia personalului (SRS10).
    expect(await screen.findByRole('status')).toHaveTextContent('La masă')
    expect(second.onCreated).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Același grup — gata' }))
    await waitFor(() => expect(second.onCreated).toHaveBeenCalledTimes(1))
    expect(second.onCreated).toHaveBeenCalledWith({ id: 'w1', status: 'seated', already: true })
    expect(h.calls).toHaveLength(2)
    expect(h.calls[1]!.p_idempotency_key).toBe(h.calls[0]!.p_idempotency_key)
    cleanup()
    // CONTROL POZITIV: succesul VĂZUT al lui B eliberează cheia.
    const third = sheet('walk_in')
    await user.click(await screen.findByRole('button', { name: 'Așază clienții' }))
    await waitFor(() => expect(third.onCreated).toHaveBeenCalledTimes(1))
    expect(h.calls).toHaveLength(3)
    expect(h.calls[2]!.p_idempotency_key).not.toBe(h.calls[1]!.p_idempotency_key)
  })

  it('SRS10 succes nevăzut → grupul URMĂTOR cu aceleași date nu e contopit tăcut', async () => {
    const user = userEvent.setup()
    let resolve: (v: unknown) => void = () => {}
    h.pending = new Promise((r) => {
      resolve = r
    })
    sheet('walk_in')
    await user.click(await screen.findByRole('button', { name: 'Așază clienții' }))
    await waitFor(() => expect(h.calls).toHaveLength(1))
    // Primul grup: foaia închisă în zbor, cererea reușește nevăzută.
    cleanup()
    h.pending = null
    resolve({ data: { ok: true, already: false, id: 'w1', status: 'seated' }, error: null })
    await new Promise((r) => setTimeout(r, 0))
    await new Promise((r) => setTimeout(r, 0))
    // Alt grup de 2, valori implicite → aceeași amprentă → aceeași cheie →
    // serverul întoarce rândul PRIMULUI grup.
    const next = sheet('walk_in')
    h.results = [
      { data: { ok: true, already: true, id: 'w1', status: 'seated' }, error: null },
      { data: { ok: true, already: false, id: 'w2', status: 'seated' }, error: null },
    ]
    await user.click(await screen.findByRole('button', { name: 'Așază clienții' }))
    expect(await screen.findByRole('status')).toHaveTextContent('există')
    expect(h.calls[1]!.p_idempotency_key).toBe(h.calls[0]!.p_idempotency_key)
    // Fără decizie: niciun „adăugat”, foaia nu se închide.
    expect(next.onCreated).not.toHaveBeenCalled()
    expect(h.toast).toEqual([])
    await user.click(screen.getByRole('button', { name: 'Alt grup — adaugă' }))
    await waitFor(() => expect(next.onCreated).toHaveBeenCalledTimes(1))
    expect(next.onCreated).toHaveBeenCalledWith({ id: 'w2', status: 'seated', already: false })
    expect(h.calls).toHaveLength(3)
    expect(h.calls[2]!.p_idempotency_key).not.toBe(h.calls[1]!.p_idempotency_key)
    expect(h.toast).toEqual(['Walk-in adăugat'])
  })

  it('SRS11 cererea agățată peste TTL → redeschiderea păstrează cheia', async () => {
    const user = userEvent.setup()
    // Ceasul avansează doar prin `offset` (fără fake timers: userEvent și
    // waitFor rămân pe timpul real).
    const realNow = Date.now.bind(Date)
    let offset = 0
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset)
    try {
      let resolve: (v: unknown) => void = () => {}
      h.pending = new Promise((r) => {
        resolve = r
      })
      sheet('walk_in')
      await user.click(await screen.findByRole('button', { name: 'Așază clienții' }))
      await waitFor(() => expect(h.calls).toHaveLength(1))
      // Foaia A se închide cu cererea în zbor; trec 11 minute.
      cleanup()
      offset += STAFF_ATTEMPT_TTL_MS + 60_000
      h.pending = null
      h.results = [{ data: { ok: true, already: true, id: 'w1', status: 'seated' }, error: null }]
      const second = sheet('walk_in')
      await user.click(await screen.findByRole('button', { name: 'Așază clienții' }))
      expect(await screen.findByRole('status')).toHaveTextContent('există')
      expect(h.calls).toHaveLength(2)
      expect(h.calls[1]!.p_idempotency_key).toBe(h.calls[0]!.p_idempotency_key)
      expect(second.onCreated).not.toHaveBeenCalled()
      cleanup()
      // A primește răspuns abia acum (nevăzut).
      resolve({ data: { ok: true, already: false, id: 'w1', status: 'seated' }, error: null })
      await new Promise((r) => setTimeout(r, 0))
      await new Promise((r) => setTimeout(r, 0))
      // CONTROL POZITIV: peste TTL de la rezolvare, fără nimic în zbor → cheie nouă.
      offset += STAFF_ATTEMPT_TTL_MS + 60_000
      const third = sheet('walk_in')
      await user.click(await screen.findByRole('button', { name: 'Așază clienții' }))
      await waitFor(() => expect(third.onCreated).toHaveBeenCalledTimes(1))
      expect(h.calls).toHaveLength(3)
      expect(h.calls[2]!.p_idempotency_key).not.toBe(h.calls[0]!.p_idempotency_key)
    } finally {
      spy.mockRestore()
    }
  })

  it('SRS12 un walk-in cu alte date nu înlocuiește cheia cererii în zbor', async () => {
    const user = userEvent.setup()
    let resolve: (v: unknown) => void = () => {}
    h.pending = new Promise((r) => {
      resolve = r
    })
    sheet('walk_in')
    await user.click(await screen.findByRole('button', { name: 'Așază clienții' }))
    await waitFor(() => expect(h.calls).toHaveLength(1))
    // Foaia A se închide cu cererea în zbor.
    cleanup()
    h.pending = null
    // Walk-in B, alte date, reușește văzut.
    const b = sheet('walk_in')
    await user.type(await screen.findByLabelText('Nume client'), 'Grupul B')
    fireEvent.change(screen.getByLabelText('Persoane'), { target: { value: '6' } })
    await user.click(screen.getByRole('button', { name: 'Așază clienții' }))
    await waitFor(() => expect(b.onCreated).toHaveBeenCalledTimes(1))
    expect(h.calls).toHaveLength(2)
    expect(h.calls[1]!.p_customer_name).toBe('Grupul B')
    // CONTROL POZITIV: B are cheia lui.
    expect(h.calls[1]!.p_idempotency_key).not.toBe(h.calls[0]!.p_idempotency_key)
    cleanup()
    // Retrimiterea datelor lui A (valorile implicite) → cheia INIȚIALĂ a lui A.
    h.results = [{ data: { ok: true, already: true, id: 'w1', status: 'seated' }, error: null }]
    const again = sheet('walk_in')
    await user.click(await screen.findByRole('button', { name: 'Așază clienții' }))
    expect(await screen.findByRole('status')).toHaveTextContent('există')
    expect(h.calls).toHaveLength(3)
    expect(h.calls[2]!.p_customer_name).toBe('')
    expect(h.calls[2]!.p_idempotency_key).toBe(h.calls[0]!.p_idempotency_key)
    expect(again.onCreated).not.toHaveBeenCalled()
    cleanup()
    resolve({ data: { ok: true, already: false, id: 'w1', status: 'seated' }, error: null })
    await new Promise((r) => setTimeout(r, 0))
  })

  it('SRS13 decizia deschisă → nicio trimitere obișnuită', async () => {
    const user = userEvent.setup()
    h.results = [
      { data: { ok: true, already: true, id: 'w1', status: 'seated' }, error: null },
      { data: { ok: true, already: false, id: 'w2', status: 'seated' }, error: null },
    ]
    const { onCreated } = sheet('walk_in')
    await user.click(await screen.findByRole('button', { name: 'Așază clienții' }))
    expect(await screen.findByRole('status')).toHaveTextContent('există')
    expect(h.calls).toHaveLength(1)
    // Butonul obișnuit nu mai există (nici în starea „Se trimite”).
    expect(screen.queryByRole('button', { name: 'Așază clienții' })).toBeNull()
    await new Promise((r) => setTimeout(r, 0))
    expect(h.calls).toHaveLength(1)
    expect(onCreated).not.toHaveBeenCalled()
    // CONTROL POZITIV: „Alt grup — adaugă” pleacă, cu cheie nouă.
    await user.click(screen.getByRole('button', { name: 'Alt grup — adaugă' }))
    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1))
    expect(h.calls).toHaveLength(2)
    expect(h.calls[1]!.p_idempotency_key).not.toBe(h.calls[0]!.p_idempotency_key)
  })

  it('SRS14 decizia deschisă → câmpurile blocate', async () => {
    const user = userEvent.setup()
    h.results = [
      { data: { ok: true, already: true, id: 'w1', status: 'seated' }, error: null },
      { data: null, error: { message: 'Failed to fetch' } },
    ]
    sheet('walk_in')
    const party = await screen.findByLabelText('Persoane')
    // CONTROL POZITIV: înainte de decizie câmpurile sunt editabile.
    expect(party).not.toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Așază clienții' }))
    expect(await screen.findByRole('status')).toHaveTextContent('există')
    expect(screen.getByLabelText('Persoane')).toBeDisabled()
    expect(screen.getByLabelText('Nume client')).toBeDisabled()
    expect(screen.getByLabelText('Telefon')).toBeDisabled()
    expect(screen.getByLabelText('Masa')).toBeDisabled()
    // Acțiunile deciziei și închiderea rămân disponibile.
    expect(screen.getByRole('button', { name: 'Același grup — gata' })).not.toBeDisabled()
    expect(screen.getByRole('button', { name: 'Închide' })).not.toBeDisabled()
    // CONTROL POZITIV: „Alt grup — adaugă” închide decizia → formular editabil.
    await user.click(screen.getByRole('button', { name: 'Alt grup — adaugă' }))
    await screen.findByRole('alert')
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.getByLabelText('Persoane')).not.toBeDisabled()
    expect(screen.getByLabelText('Nume client')).not.toBeDisabled()
  })

  it('SRS15 cererea în zbor → câmpurile blocate, închiderea liberă', async () => {
    const user = userEvent.setup()
    let resolve: (v: unknown) => void = () => {}
    h.pending = new Promise((r) => {
      resolve = r
    })
    const { onClose, onCreated } = sheet('walk_in')
    const party = await screen.findByLabelText('Persoane')
    fireEvent.change(party, { target: { value: '4' } })
    await user.click(screen.getByRole('button', { name: 'Așază clienții' }))
    await waitFor(() => expect(h.calls).toHaveLength(1))
    for (const label of ['Persoane', 'Nume client', 'Telefon', 'Masa', 'Mențiuni'])
      expect(screen.getByLabelText(label), label).toBeDisabled()
    const close = screen.getByRole('button', { name: 'Închide' })
    expect(close).not.toBeDisabled()
    fireEvent.click(close)
    expect(onClose).toHaveBeenCalledTimes(1)
    // CONTROL POZITIV: refuzul deblochează câmpurile, cu valorile păstrate.
    h.pending = null
    resolve({ data: null, error: { message: 'Failed to fetch' } })
    await screen.findByRole('alert')
    expect(screen.getByLabelText('Persoane')).not.toBeDisabled()
    expect(screen.getByLabelText('Persoane')).toHaveValue(4)
    await user.click(screen.getByRole('button', { name: 'Așază clienții' }))
    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1))
    expect(h.calls[1]!.p_party_size).toBe(4)
  })

  it('SRS16 cererea în zbor → Tab nu iese din foaie', async () => {
    const user = userEvent.setup()
    h.pending = new Promise(() => {})
    sheet('walk_in')
    await user.click(await screen.findByRole('button', { name: 'Așază clienții' }))
    await waitFor(() => expect(screen.getByLabelText('Persoane')).toBeDisabled())
    const close = screen.getByRole('button', { name: 'Închide' })
    close.focus()
    // `false` = capcana a oprit navigarea nativă și a ținut focusul.
    expect(fireEvent.keyDown(close, { key: 'Tab' })).toBe(false)
    expect(fireEvent.keyDown(close, { key: 'Tab', shiftKey: true })).toBe(false)
    expect(close).toHaveFocus()
  })
})

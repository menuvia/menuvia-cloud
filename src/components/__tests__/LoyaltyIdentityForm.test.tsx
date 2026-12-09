// LoyaltyIdentityForm (lotul C8c, mig 337; PH-4b) — telefonul cardului de
// puncte de pe meniul QR pleacă în E.164, după o confirmare a numărului afișat
// cu prefixul, iar codul cardului se păstrează doar dacă serverul îl confirmă.
//
//   C8cF1  „0712 345 678” cu +40 implicit → confirmare „+40 712 345 678”,
//          abia apoi se salvează „+40712345678” și se re-citește starea.
//          [PICĂ: salvarea textului tastat brut / salvare fără confirmare]
//   C8cF2  Turistul suedez (SE +46, „070 123 45 67”) → „+46701234567”, NU
//          „0701234567” (care ar cădea pe portofelul unui român).
//          [PICĂ: câmpul vechi, `<input>` liber fără prefix]
//   C8cF3  „Modific” întoarce la editare fără să salveze nimic.
//   C8cF4  Număr invalid → mesajul `phone_invalid`, fără confirmare.
//   C8cF5  Codul: confirmat de server → păstrat + „Card regăsit”; cod greșit →
//          „nu se potrivește”, nimic păstrat. [PICĂ: păstrarea oricărui cod tastat]
//   C8cF6  Confirmarea e în limba meniului (de), cu numărul formatat.
//   C8cF7  Codul CORECT peste plafon (`rate_limited`) sau la eroare (`null`)
//          → „reîncearcă”, NU „nu se potrivește”, nimic păstrat. [PICĂ: orice
//          răspuns fără codul egal tratat ca nepotrivire]. Control pozitiv: un
//          răspuns normal cu alt cod dă tot „nu se potrivește” (C8cF5).
//   C8cF8  Un cod păstrat la ALT restaurant nu ascunde intrarea codului aici.
//          [PICĂ: cheie globală — după o verificare la A, „Ai deja card…?”
//          dispărea la orice local]
//   C8cF9  Storage care ARUNCĂ (Safari „Block All Cookies”, RESID-15): numărul
//          confirmat pleacă totuși în `p_phone` la AMBELE căutări (telefon și
//          cod). [PICĂ: căutările recitesc numărul din localStorage → `p_phone:
//          null` și codul CORECT iese „nu se potrivește”]. Control pozitiv:
//          C8cF1/C8cF5 pe storage sănătos.
//   C8cF10 Căutarea după telefon peste plafon (`rate_limited`) NU urcă la
//          părinte (care ar ascunde tot cardul, cu intrarea codului): mesaj +
//          „Reîncearcă”, intrarea codului rămâne; reîncercarea reușită dă starea
//          părintelui. [PICĂ: `onState` primește răspunsul incomplet]
//   C8cF11 Identitatea CONFIRMATĂ urcă la părinte prin `onIdentity`: telefonul
//          după confirmare, apoi {telefon, cod} după un cod confirmat de server;
//          un cod greșit NU urcă. [PICĂ: părintele leagă comanda doar din
//          localStorage → cu storage care aruncă, comanda nu primește puncte]
//   C8cF12 Clichet pe QrMenuPage: `onIdentity` e cablat, iar legarea comenzii
//          și reîmprospătarea de după ea primesc identitatea din memorie.
// Control pozitiv: C8cF1 verifică întâi că RPC-ul NU a fost chemat înainte de
// confirmare, apoi că a fost chemat cu E.164.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

const h = vi.hoisted(() => ({ rpc: vi.fn() }))
vi.mock('../../lib/supabase', () => ({ supabase: { rpc: h.rpc } }))

import LoyaltyIdentityForm from '../LoyaltyIdentityForm'

const COLORS = { bg: 'white', surface: 'white', text: 'black', text2: 'gray', text3: 'gray', border: 'gray' }
const PHONE_KEY = 'menuvia_loyalty_phone'
const CODE_KEY = 'menuvia_loyalty_code:rest-1'

function renderForm(lang = 'ro', onState = vi.fn(), onIdentity?: (id: { phone: string; code?: string }) => void) {
  render(
    <LoyaltyIdentityForm
      lang={lang}
      qrTokenId="tok-1"
      restaurantId="rest-1"
      colors={COLORS}
      fontFamily="sans-serif"
      shortCode={null}
      showCode
      onState={onState}
      onIdentity={onIdentity}
    />,
  )
  return onState
}

beforeEach(() => {
  localStorage.clear()
  h.rpc.mockReset()
  h.rpc.mockResolvedValue({ data: { enabled: true, points: 0, short_code: null }, error: null })
})

describe('LoyaltyIdentityForm (C8c)', () => {
  it('C8cF1 un număr românesc se confirmă afișat cu prefixul, apoi pleacă în E.164', async () => {
    const onState = renderForm()
    await userEvent.type(screen.getByPlaceholderText('Telefon (opțional)'), '0712 345 678')
    await userEvent.click(screen.getByRole('button', { name: 'Salvează' }))
    expect(screen.getByText(/Confirmi numărul \+40 712 345 678\?/)).toBeInTheDocument()
    expect(localStorage.getItem(PHONE_KEY)).toBeNull()
    expect(h.rpc).not.toHaveBeenCalled()

    await userEvent.click(screen.getByRole('button', { name: 'Da, e numărul meu' }))
    expect(localStorage.getItem(PHONE_KEY)).toBe('+40712345678')
    await waitFor(() => expect(onState).toHaveBeenCalled())
    const [fn, payload] = h.rpc.mock.calls[0]
    expect(fn).toBe('get_loyalty_state')
    expect(payload).toMatchObject({ p_qr_token_id: 'tok-1', p_phone: '+40712345678' })
  })

  it('C8cF2 turistul suedez cu „07…” național nu ajunge pe un număr românesc', async () => {
    renderForm()
    await userEvent.selectOptions(screen.getByRole('combobox', { name: /prefixul țării/i }), '46')
    await userEvent.type(screen.getByPlaceholderText('Telefon (opțional)'), '070 123 45 67')
    await userEvent.click(screen.getByRole('button', { name: 'Salvează' }))
    expect(screen.getByText(/\+46 701 234 567/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Da, e numărul meu' }))
    expect(localStorage.getItem(PHONE_KEY)).toBe('+46701234567')
  })

  it('C8cF3 „Modific” întoarce la editare fără să salveze', async () => {
    renderForm()
    await userEvent.type(screen.getByPlaceholderText('Telefon (opțional)'), '0712345678')
    await userEvent.click(screen.getByRole('button', { name: 'Salvează' }))
    await userEvent.click(screen.getByRole('button', { name: 'Modific' }))
    expect(screen.getByPlaceholderText('Telefon (opțional)')).toHaveValue('0712345678')
    expect(localStorage.getItem(PHONE_KEY)).toBeNull()
    expect(h.rpc).not.toHaveBeenCalled()
  })

  it('C8cF4 un număr invalid nu ajunge la confirmare', async () => {
    renderForm()
    await userEvent.type(screen.getByPlaceholderText('Telefon (opțional)'), '12')
    await userEvent.click(screen.getByRole('button', { name: 'Salvează' }))
    expect(screen.getByRole('alert')).toHaveTextContent(/Număr de telefon invalid/)
    expect(screen.queryByText(/Confirmi numărul/)).not.toBeInTheDocument()
  })

  it('C8cF5 codul se păstrează doar când serverul îl confirmă', async () => {
    localStorage.setItem(PHONE_KEY, '+40712345678')
    h.rpc.mockImplementation((_fn: string, args: Record<string, unknown>) =>
      Promise.resolve({
        data: { enabled: true, points: 31, short_code: args.p_short_code === 'ABC123' ? 'ABC123' : null },
        error: null,
      }),
    )
    const onState = renderForm()
    await userEvent.click(screen.getByRole('button', { name: /Introdu codul cardului/ }))
    const input = screen.getByRole('textbox', { name: /Codul cardului/ })

    await userEvent.type(input, 'zzz999')
    await userEvent.click(screen.getByRole('button', { name: 'Verifică' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Codul nu se potrivește cu acest număr.')
    expect(localStorage.getItem(CODE_KEY)).toBeNull()
    expect(onState).not.toHaveBeenCalled()

    await userEvent.clear(input)
    await userEvent.type(input, 'abc 123')
    await userEvent.click(screen.getByRole('button', { name: 'Verifică' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Card regăsit ✓')
    expect(localStorage.getItem(CODE_KEY)).toBe('ABC123')
    expect(h.rpc).toHaveBeenLastCalledWith(
      'get_loyalty_state',
      expect.objectContaining({ p_phone: '+40712345678', p_short_code: 'ABC123' }),
    )
    expect(onState).toHaveBeenCalledWith(expect.objectContaining({ points: 31 }))
  })

  it('C8cF7 plafonul sau o eroare nu se raportează drept cod greșit', async () => {
    localStorage.setItem(PHONE_KEY, '+40712345678')
    h.rpc
      .mockResolvedValueOnce({ data: { enabled: true, rate_limited: true }, error: null })
      .mockResolvedValueOnce({ data: null, error: { code: '500', message: 'boom' } })
    const onState = renderForm()
    await userEvent.click(screen.getByRole('button', { name: /Introdu codul cardului/ }))
    await userEvent.type(screen.getByRole('textbox', { name: /Codul cardului/ }), 'ABC123')

    await userEvent.click(screen.getByRole('button', { name: 'Verifică' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Nu am putut verifica codul acum. Reîncearcă în câteva minute.',
    )
    expect(screen.queryByText('Codul nu se potrivește cu acest număr.')).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Verifică' }))
    await waitFor(() => expect(h.rpc).toHaveBeenCalledTimes(2))
    expect(screen.getByRole('alert')).toHaveTextContent(/Reîncearcă în câteva minute/)
    expect(localStorage.getItem(CODE_KEY)).toBeNull()
    expect(onState).not.toHaveBeenCalled()
  })

  it('C8cF8 codul păstrat la alt restaurant nu ascunde intrarea codului', () => {
    localStorage.setItem(PHONE_KEY, '+40712345678')
    localStorage.setItem('menuvia_loyalty_code:rest-alt', 'XYZ789')
    renderForm()
    expect(screen.getByRole('button', { name: /Introdu codul cardului/ })).toBeInTheDocument()
  })

  it('C8cF6 confirmarea e în limba meniului', async () => {
    renderForm('de')
    await userEvent.type(screen.getByPlaceholderText('Telefon (optional)'), '0712345678')
    await userEvent.click(screen.getByRole('button', { name: 'Speichern' }))
    expect(screen.getByText('Ist +40 712 345 678 deine Nummer? Deine Punkte werden damit verknüpft.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Ja, das ist meine' })).toBeInTheDocument()
  })

  it('C8cF9 cu storage care aruncă, numărul confirmat pleacă la ambele căutări', async () => {
    const boom = () => {
      throw new DOMException('blocked', 'SecurityError')
    }
    const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(boom)
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(boom)
    try {
      h.rpc.mockImplementation((_fn: string, args: Record<string, unknown>) =>
        Promise.resolve({
          data: {
            enabled: true,
            points: 7,
            short_code: args.p_phone === '+40712345678' && args.p_short_code === 'ABC123' ? 'ABC123' : null,
          },
          error: null,
        }),
      )
      renderForm()
      await userEvent.type(screen.getByPlaceholderText('Telefon (opțional)'), '0712345678')
      await userEvent.click(screen.getByRole('button', { name: 'Salvează' }))
      await userEvent.click(screen.getByRole('button', { name: 'Da, e numărul meu' }))
      await waitFor(() => expect(h.rpc).toHaveBeenCalledTimes(1))
      expect(h.rpc.mock.calls[0][1]).toMatchObject({ p_phone: '+40712345678' })

      await userEvent.click(screen.getByRole('button', { name: /Introdu codul cardului/ }))
      await userEvent.type(screen.getByRole('textbox', { name: /Codul cardului/ }), 'ABC123')
      await userEvent.click(screen.getByRole('button', { name: 'Verifică' }))
      expect(await screen.findByRole('status')).toHaveTextContent('Card regăsit ✓')
      expect(h.rpc).toHaveBeenLastCalledWith(
        'get_loyalty_state',
        expect.objectContaining({ p_phone: '+40712345678', p_short_code: 'ABC123' }),
      )
      expect(screen.queryByText('Codul nu se potrivește cu acest număr.')).not.toBeInTheDocument()
    } finally {
      get.mockRestore()
      set.mockRestore()
    }
  })

  it('C8cF10 căutarea după telefon peste plafon păstrează forma și se poate reîncerca', async () => {
    h.rpc
      .mockResolvedValueOnce({ data: { enabled: true, rate_limited: true }, error: null })
      .mockResolvedValueOnce({ data: { enabled: true, points: 12, short_code: null }, error: null })
    const onState = renderForm()
    await userEvent.type(screen.getByPlaceholderText('Telefon (opțional)'), '0712345678')
    await userEvent.click(screen.getByRole('button', { name: 'Salvează' }))
    await userEvent.click(screen.getByRole('button', { name: 'Da, e numărul meu' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Numărul e salvat, dar nu am putut citi cardul acum. Reîncearcă în câteva minute.',
    )
    expect(onState).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: /Introdu codul cardului/ })).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Reîncearcă' }))
    await waitFor(() => expect(onState).toHaveBeenCalledWith(expect.objectContaining({ points: 12 })))
    expect(h.rpc).toHaveBeenCalledTimes(2)
    expect(h.rpc.mock.calls[1][1]).toMatchObject({ p_phone: '+40712345678' })
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('C8cF11 identitatea confirmată urcă la părinte; codul greșit nu', async () => {
    h.rpc.mockImplementation((_fn: string, args: Record<string, unknown>) =>
      Promise.resolve({
        data: { enabled: true, points: 3, short_code: args.p_short_code === 'ABC123' ? 'ABC123' : 'ZZZ999' },
        error: null,
      }),
    )
    const onIdentity = vi.fn()
    renderForm('ro', vi.fn(), onIdentity)
    await userEvent.type(screen.getByPlaceholderText('Telefon (opțional)'), '0712345678')
    await userEvent.click(screen.getByRole('button', { name: 'Salvează' }))
    expect(onIdentity).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Da, e numărul meu' }))
    await waitFor(() => expect(onIdentity).toHaveBeenCalledWith({ phone: '+40712345678', code: undefined }))

    await userEvent.click(screen.getByRole('button', { name: /Introdu codul cardului/ }))
    const input = screen.getByRole('textbox', { name: /Codul cardului/ })
    await userEvent.type(input, 'WRONG1')
    await userEvent.click(screen.getByRole('button', { name: 'Verifică' }))
    expect(await screen.findByText('Codul nu se potrivește cu acest număr.')).toBeInTheDocument()
    expect(onIdentity).toHaveBeenCalledTimes(1)

    await userEvent.clear(input)
    await userEvent.type(input, 'ABC123')
    await userEvent.click(screen.getByRole('button', { name: 'Verifică' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Card regăsit ✓')
    expect(onIdentity).toHaveBeenLastCalledWith({ phone: '+40712345678', code: 'ABC123' })
  })

  it('C8cF12 QrMenuPage leagă comanda cu identitatea din memorie', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/pages/QrMenuPage.tsx'), 'utf8')
    expect(src).toMatch(/onIdentity=\{\(id\) => \{\s*loyaltyIdentityRef\.current = id/)
    expect(src).toMatch(/attachOrderToLoyalty\(result\.id, ctx\.token\.id, ctx\.restaurant\.id, lid\?\.phone, lid\?\.code\)/)
    expect(src).toMatch(/fetchLoyaltyState\(ctx\.token\.id, ctx\.restaurant\.id, lid\?\.code, lid\?\.phone\)/)
  })
})

// LoyaltyIdentityForm — telefonul și codul cardului de puncte pe meniul QR
// (lotul C8c, mig 337; PH-4b).
//
// • Telefonul trece prin PhoneInput (prefix VIZIBIL, implicit +40) și pleacă în
//   E.164: un „07…” străin nu mai cade pe portofelul unui român.
// • Înainte de salvare oaspetele CONFIRMĂ numărul, afișat formatat cu prefixul
//   (`+46 701 234 567`) — un număr greșit leagă punctele de altcineva.
// • Codul cardului: serverul dă cardul găsit pe telefon unui ALT dispozitiv
//   doar cu codul (fără SMS nu există dovadă de posesie a numărului). Codul
//   tastat se păstrează local (per restaurant) DOAR dacă serverul l-a
//   confirmat. „Nu se potrivește” apare DOAR la un răspuns normal cu alt cod;
//   peste plafon (`rate_limited`) sau la eroare (`null`) mesajul cere o
//   reîncercare — altfel cine tasta codul CORECT afla că e greșit. Ghicirea
//   codului e plafonată server-side pe (restaurant, număr), în ambele RPC-uri
//   (mig 337 §2b), nu doar de rate-limit-ul 258 per token.
// • Ambele căutări trimit EXPLICIT numărul confirmat (din state, nu recitit
//   din localStorage — un storage care aruncă dădea `p_phone: null`).
// • Căutarea după telefon peste plafon (`rate_limited`) NU urcă la părinte:
//   QrMenuPage ascunde tot cardul pe `rate_limited`, deci forma (cu intrarea
//   codului) ar fi dispărut fără nicio reîncercare. Rămâne aici, cu mesaj +
//   buton „Reîncearcă”.
import { useId, useState } from 'react'
import { T } from '../lib/publicMenuStrings'
import { Tf } from '../lib/guestI18n'
import PhoneInput from './PhoneInput'
import { DEFAULT_CALLING_CODE, formatE164ForDisplay, toE164 } from '../lib/phone'
import {
  fetchLoyaltyState,
  getStoredLoyaltyCode,
  getStoredLoyaltyPhone,
  normalizeLoyaltyCode,
  storeLoyaltyCode,
  storeLoyaltyPhone,
  type LoyaltyState,
} from '../lib/loyalty'

export interface LoyaltyIdentityColors {
  bg: string
  surface: string
  text: string
  text2: string
  text3: string
  border: string
}

export interface LoyaltyIdentityFormProps {
  lang: string
  qrTokenId: string
  /** Restaurantul meniului — codul cardului se păstrează per local. */
  restaurantId: string
  colors: LoyaltyIdentityColors
  fontFamily: string
  /** Codul cardului citit de server pentru acest dispozitiv (sau null). */
  shortCode: string | null
  /** Arată rândul cu codul (ascuns când cardul de recompensă îl arată deja). */
  showCode: boolean
  /** Starea nouă după salvarea telefonului / verificarea codului. */
  onState: (s: LoyaltyState | null) => void
  /**
   * Identitatea CONFIRMATĂ (telefon + cod verificat), urcată la părinte ca să
   * plece explicit și la legarea comenzii / reîmprospătări — localStorage poate
   * arunca (RESID-15), deci nu e canal de transport între componente.
   */
  onIdentity?: (id: LoyaltyIdentity) => void
}

export interface LoyaltyIdentity {
  phone: string
  code?: string
}

export default function LoyaltyIdentityForm({
  lang,
  qrTokenId,
  restaurantId,
  colors,
  fontFamily,
  shortCode,
  showCode,
  onState,
  onIdentity,
}: LoyaltyIdentityFormProps) {
  const [storedPhone, setStoredPhone] = useState(() => getStoredLoyaltyPhone())
  const [storedCode, setStoredCode] = useState(() => getStoredLoyaltyCode(restaurantId))
  const [cc, setCc] = useState<string>(DEFAULT_CALLING_CODE)
  const [national, setNational] = useState('')
  const [pending, setPending] = useState<string | null>(null)
  const [phoneError, setPhoneError] = useState(false)
  const [codeOpen, setCodeOpen] = useState(false)
  const [code, setCode] = useState('')
  const [codeMsg, setCodeMsg] = useState<'ok' | 'mismatch' | 'retry' | null>(null)
  const [busy, setBusy] = useState(false)
  const [phoneRetry, setPhoneRetry] = useState(false)
  const phoneId = useId()

  const field = {
    minHeight: 40,
    padding: '8px 12px',
    borderRadius: 10,
    border: `1.5px solid ${colors.border}`,
    background: colors.bg,
    color: colors.text,
    // 16px minim: sub 16 iOS face zoom la focus (ux-guest-5).
    fontSize: 16,
    fontFamily,
    boxSizing: 'border-box' as const,
  }
  const button = {
    minHeight: 40,
    padding: '8px 14px',
    borderRadius: 10,
    border: `1.5px solid ${colors.border}`,
    background: colors.surface,
    color: colors.text,
    fontSize: 13,
    fontWeight: 600,
    cursor: 'pointer',
    fontFamily,
  }
  const small = { fontSize: 11, color: colors.text3, marginTop: 6, lineHeight: 1.45 }

  function askConfirm(): void {
    const e164 = toE164(cc, national)
    setPhoneError(e164 === null)
    setPending(e164)
  }

  async function confirmPhone(): Promise<void> {
    if (!pending) return
    const phone = pending
    storeLoyaltyPhone(phone)
    setStoredPhone(phone)
    setPending(null)
    onIdentity?.({ phone, code: storedCode || undefined })
    await lookupPhone(phone)
  }

  async function lookupPhone(phone: string): Promise<void> {
    setBusy(true)
    setPhoneRetry(false)
    try {
      const s = await fetchLoyaltyState(qrTokenId, restaurantId, undefined, phone)
      if (s?.rate_limited) {
        // Răspuns incomplet (fără puncte/cod): nu-l dăm părintelui.
        setPhoneRetry(true)
        return
      }
      onState(s)
    } finally {
      setBusy(false)
    }
  }

  async function checkCode(): Promise<void> {
    const c = normalizeLoyaltyCode(code)
    if (!c || busy) return
    setBusy(true)
    try {
      const s = await fetchLoyaltyState(qrTokenId, restaurantId, c, storedPhone || undefined)
      if (s === null || s.rate_limited) {
        // Serverul n-a verificat codul (eroare / plafon) — nu e „greșit”.
        setCodeMsg('retry')
      } else if (s.short_code === c) {
        storeLoyaltyCode(restaurantId, c)
        setStoredCode(c)
        if (storedPhone) onIdentity?.({ phone: storedPhone, code: c })
        setCodeMsg('ok')
        setPhoneRetry(false)
        onState(s)
      } else {
        setCodeMsg('mismatch')
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <div style={{ marginTop: 10 }}>
      {showCode && shortCode ? (
        <div style={{ fontSize: 12, color: colors.text2, lineHeight: 1.5, marginBottom: 8 }}>
          {Tf(lang, 'loyalty_card_code', { code: shortCode })}
        </div>
      ) : null}

      {storedPhone === '' && pending === null ? (
        <div>
          <label
            htmlFor={phoneId}
            style={{ display: 'block', fontSize: 12, color: colors.text2, marginBottom: 6 }}
          >
            {T(lang, 'loyalty_phone_aria')}
          </label>
          <PhoneInput
            cc={cc}
            national={national}
            onCcChange={(v) => {
              setCc(v)
              setPhoneError(false)
            }}
            onNationalChange={(v) => {
              setNational(v)
              setPhoneError(false)
            }}
            lang={lang}
            placeholder={T(lang, 'loyalty_phone_opt')}
            inputStyle={field}
            hintColor={colors.text3}
            inputId={phoneId}
          />
          {phoneError ? (
            <div role="alert" style={{ ...small, color: colors.text }}>
              {T(lang, 'phone_invalid')}
            </div>
          ) : null}
          <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 8 }}>
            <button type="button" onClick={askConfirm} className="pressable" style={button}>
              {T(lang, 'save')}
            </button>
          </div>
          <div style={small}>{T(lang, 'loyalty_phone_hint')}</div>
        </div>
      ) : null}

      {pending !== null ? (
        <div role="group" aria-label={T(lang, 'loyalty_phone_aria')}>
          <div style={{ fontSize: 13, color: colors.text, lineHeight: 1.5 }}>
            {Tf(lang, 'loyalty_phone_confirm', { phone: formatE164ForDisplay(pending) })}
          </div>
          <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
            <button type="button" onClick={() => void confirmPhone()} className="pressable" style={button}>
              {T(lang, 'loyalty_phone_yes')}
            </button>
            <button type="button" onClick={() => setPending(null)} className="pressable" style={button}>
              {T(lang, 'loyalty_phone_edit')}
            </button>
          </div>
        </div>
      ) : null}

      {phoneRetry && storedPhone !== '' ? (
        <div>
          <div role="alert" style={{ ...small, color: colors.text }}>
            {T(lang, 'loyalty_phone_retry')}
          </div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 8 }}>
            <button
              type="button"
              onClick={() => void lookupPhone(storedPhone)}
              disabled={busy}
              className="pressable"
              style={button}
            >
              {T(lang, 'retry')}
            </button>
          </div>
        </div>
      ) : null}

      {storedPhone !== '' && storedCode === '' && codeMsg !== 'ok' ? (
        <div>
          {!codeOpen ? (
            <button
              type="button"
              onClick={() => setCodeOpen(true)}
              style={{
                background: 'none',
                border: 'none',
                padding: 0,
                color: colors.text2,
                fontSize: 12,
                textDecoration: 'underline',
                cursor: 'pointer',
                fontFamily,
                textAlign: 'left',
              }}
            >
              {T(lang, 'loyalty_code_have')}
            </button>
          ) : (
            <div style={{ display: 'flex', gap: 8 }}>
              <input
                value={code}
                onChange={(e) => {
                  setCode(e.target.value)
                  setCodeMsg(null)
                }}
                maxLength={8}
                autoCapitalize="characters"
                autoComplete="off"
                aria-label={T(lang, 'loyalty_code_aria')}
                placeholder={T(lang, 'loyalty_code_aria')}
                style={{ ...field, flex: 1, minWidth: 0, letterSpacing: '0.12em' }}
              />
              <button
                type="button"
                onClick={() => void checkCode()}
                disabled={busy}
                className="pressable"
                style={button}
              >
                {T(lang, 'loyalty_code_check')}
              </button>
            </div>
          )}
          {codeMsg === 'mismatch' || codeMsg === 'retry' ? (
            <div role="alert" style={{ ...small, color: colors.text }}>
              {T(lang, codeMsg === 'retry' ? 'loyalty_code_retry' : 'loyalty_code_mismatch')}
            </div>
          ) : null}
        </div>
      ) : null}

      {codeMsg === 'ok' ? (
        <div role="status" style={{ ...small, color: colors.text2 }}>
          {T(lang, 'loyalty_code_ok')}
        </div>
      ) : null}
    </div>
  )
}

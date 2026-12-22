// src/components/PaymentConfirmedScreen.tsx
// ─────────────────────────────────────────────────────────────────
// Ecran afișat după ce comanda devine `paid` (status terminal).
// Conține:
//   1. Animație checkmark + mesaj "Plată confirmată!"
//   2. Feedback widget rotativ (experiență plată / servire / mâncare)
//   3. Google Review CTA (apare TUTUROR, la finalul feedback-ului — fără filtrare
//      după notă: Google interzice „review gating", iar a arăta linkul doar celor
//      mulțumiți e exact asta)
//   4. Sumar plată (subtotal, tips, total)
//   5. Buton "Am nevoie de bonul fiscal"
//   6. Limba = cea aleasă de oaspete în meniu (prop `lang`, T() pe cele 7
//      limbi — decizia C4; înainte avea propriul comutator RO/EN din lib/i18n)
//
// Folosit din OrderTracker când status === 'paid'.
// ─────────────────────────────────────────────────────────────────
import { useState, useEffect } from 'react'
import { supabase } from '../lib/supabase'
import type { OrderConfirmationPayload } from '../lib/orders'
import { fmtPrice, type MenuCurrency } from '../lib/currency'
import { T } from '../lib/publicMenuStrings'
import { Tf } from '../lib/guestI18n'
import { legibleOn, readableTextOn } from '../lib/themes'
import { Icon } from './ui/Icon'

const PUB = { bg: '#F8F3EB', text: '#1A1208', muted: '#6B5A3F' } as const

// Acceptă DOAR scheme http/https pentru href-uri provenite din date editabile de
// restaurant (google_review_url). Blochează javascript:/data: etc. → anti-XSS pe
// ecranul public de plată (audit P2). Returnează null pentru orice URL nesigur.
function safeHttpUrl(u: string | null | undefined): string | null {
  if (!u) return null
  try {
    const proto = new URL(u).protocol
    return proto === 'https:' || proto === 'http:' ? u : null
  } catch {
    return null
  }
}

interface PaymentConfirmedScreenProps {
  confirmation: OrderConfirmationPayload
  restaurantName: string
  googleReviewUrl: string | null
  accent: string
  tipsAmount?: number
  fastPayFee?: number
  onRequestFiscalReceipt?: () => void
  fiscalReceiptRequested?: boolean
  // Sesiunea mesei: submit_order_feedback (mig 094) RESPINGE feedback-ul pe
  // comenzile de la masă fără sesiune validă — fără ea, tot funnel-ul e mort
  // pe cazul principal (QR la masă), cu eroarea înghițită silențios.
  sessionId?: string | null
  // Moneda meniului (mig 205) — default RON, ca la call-site-urile istorice.
  currency?: MenuCurrency
  // Limba aleasă de oaspete în meniu — default 'ro'.
  lang?: string
  // „Fără branding" (theme_settings.hide_branding, gate-uit la citire în mig
  // 281): ascunde „Powered by Menuvia", ca pe restul meniului.
  hideBranding?: boolean
}

export default function PaymentConfirmedScreen({
  confirmation,
  restaurantName,
  googleReviewUrl,
  accent,
  tipsAmount = 0,
  fastPayFee = 0,
  onRequestFiscalReceipt,
  fiscalReceiptRequested = false,
  sessionId = null,
  currency = 'RON',
  lang = 'ro',
  hideBranding = false,
}: PaymentConfirmedScreenProps) {
  const total = Number(confirmation.total) || 0
  const subtotal = total - tipsAmount - fastPayFee

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        background: PUB.bg,
        zIndex: 300,
        overflowY: 'auto',
        padding: '24px 16px 48px',
      }}
    >
      <div style={{ maxWidth: 480, margin: '0 auto' }}>
        {/* Animație checkmark */}
        <CheckmarkAnimation accent={accent} />

        {/* Mesaj */}
        <h1
          style={{
            fontFamily: 'Fraunces, Georgia, serif',
            fontSize: 28,
            fontWeight: 700,
            color: PUB.text,
            textAlign: 'center',
            margin: '8px 0 12px',
          }}
        >
          {T(lang, 'paid_title')}
        </h1>
        <p
          style={{
            fontSize: 14,
            color: PUB.muted,
            textAlign: 'center',
            margin: '0 0 28px',
            lineHeight: 1.5,
            whiteSpace: 'pre-line',
          }}
        >
          {T(lang, 'paid_subtitle')}
        </p>

        {/* Feedback widget */}
        <FeedbackWidget
          orderId={confirmation.id}
          restaurantName={restaurantName}
          googleReviewUrl={googleReviewUrl}
          accent={accent}
          sessionId={sessionId}
          lang={lang}
        />

        {/* Sumar plată */}
        <div
          style={{
            background: '#FFFFFF',
            border: '1px solid #E8DFD0',
            borderRadius: 14,
            padding: 20,
            marginTop: 24,
          }}
        >
          <SummaryRow label={T(lang, 'subtotal')} value={fmtPrice(subtotal, currency, lang)} />
          {tipsAmount > 0 && (
            <SummaryRow label={T(lang, 'tip')} value={fmtPrice(tipsAmount, currency, lang)} muted />
          )}
          {fastPayFee > 0 && (
            <SummaryRow
              label={T(lang, 'fast_pay_fee')}
              value={fmtPrice(fastPayFee, currency, lang)}
              muted
            />
          )}
          <div
            style={{
              height: 1,
              background: '#E8DFD0',
              margin: '12px 0',
              borderTop: '1px dashed #D5CBB8',
              opacity: 0.6,
            }}
          />
          <SummaryRow label={T(lang, 'total')} value={fmtPrice(total, currency, lang)} bold />

          {/* Buton bon fiscal */}
          {onRequestFiscalReceipt && (
            <button
              type="button"
              onClick={onRequestFiscalReceipt}
              disabled={fiscalReceiptRequested}
              style={{
                width: '100%',
                marginTop: 16,
                padding: '14px 16px',
                background: 'transparent',
                border: `1.5px solid ${fiscalReceiptRequested ? '#7EB87E' : PUB.text}`,
                borderRadius: 999,
                color: fiscalReceiptRequested ? '#4CAF6E' : PUB.text,
                fontSize: 14,
                fontWeight: 600,
                fontFamily: 'DM Sans, sans-serif',
                cursor: fiscalReceiptRequested ? 'default' : 'pointer',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 8,
                transition: 'all 0.2s',
              }}
            >
              <Icon
                name={fiscalReceiptRequested ? 'check' : 'receipt'}
                size={20}
                strokeWidth={1.5}
              />
              {fiscalReceiptRequested
                ? T(lang, 'fiscal_requested')
                : T(lang, 'need_fiscal_receipt')}
            </button>
          )}
        </div>

        {/* Powered by — ascuns pe „Fără branding" */}
        {!hideBranding && (
          <div
            style={{
              textAlign: 'center',
              marginTop: 32,
              fontSize: 12,
              color: PUB.muted,
              opacity: 0.6,
            }}
          >
            {T(lang, 'powered_by')} <strong style={{ color: accent }}>Menuvia</strong>
          </div>
        )}
      </div>
    </div>
  )
}

// ─────────────────────────────────────────────────────────────────
// CheckmarkAnimation — animație SVG cu cerc + check
// ─────────────────────────────────────────────────────────────────
function CheckmarkAnimation({ accent }: { accent: string }) {
  const [animated, setAnimated] = useState(false)
  useEffect(() => {
    const t = setTimeout(() => setAnimated(true), 50)
    return () => clearTimeout(t)
  }, [])

  return (
    <div
      style={{
        display: 'flex',
        justifyContent: 'center',
        alignItems: 'center',
        padding: '32px 0 16px',
        position: 'relative',
      }}
    >
      {/* Floating dots */}
      <Dot color={accent} top={20} left="20%" delay={0.3} />
      <Dot color={accent} top={60} right="22%" delay={0.5} />
      <Dot color={accent} top={75} left="32%" delay={0.7} />
      <Dot color={accent} top={10} right="32%" delay={0.4} />

      <svg
        width="96"
        height="96"
        viewBox="0 0 96 96"
        style={{
          transform: animated ? 'scale(1)' : 'scale(0)',
          transition: 'transform 0.5s cubic-bezier(0.34, 1.56, 0.64, 1)',
        }}
      >
        {/* Cerc */}
        <circle
          cx="48"
          cy="48"
          r="44"
          fill={accent}
          opacity="0.15"
          style={{
            transform: animated ? 'scale(1)' : 'scale(0)',
            transformOrigin: 'center',
            transition: 'transform 0.4s ease-out',
          }}
        />
        <circle cx="48" cy="48" r="32" fill={accent} />
        {/* Checkmark */}
        <path
          d="M 32 48 L 44 60 L 64 38"
          stroke="#FFFFFF"
          strokeWidth="5"
          strokeLinecap="round"
          strokeLinejoin="round"
          fill="none"
          style={{
            strokeDasharray: 60,
            strokeDashoffset: animated ? 0 : 60,
            transition: 'stroke-dashoffset 0.5s ease-out 0.2s',
          }}
        />
      </svg>
    </div>
  )
}

function Dot({
  color,
  top,
  left,
  right,
  delay,
}: {
  color: string
  top: number
  left?: string
  right?: string
  delay: number
}) {
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    const t = setTimeout(() => setVisible(true), delay * 1000)
    return () => clearTimeout(t)
  }, [delay])
  return (
    <div
      style={{
        position: 'absolute',
        top,
        left,
        right,
        width: 6,
        height: 6,
        background: color,
        borderRadius: 2,
        transform: `rotate(45deg) scale(${visible ? 1 : 0})`,
        opacity: visible ? 0.8 : 0,
        transition: 'all 0.4s ease-out',
      }}
    />
  )
}

// ─────────────────────────────────────────────────────────────────
// SummaryRow — un rând în sumar
// ─────────────────────────────────────────────────────────────────
function SummaryRow({
  label,
  value,
  bold,
  muted,
}: {
  label: string
  value: string
  bold?: boolean
  muted?: boolean
}) {
  return (
    <div
      style={{
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'baseline',
        padding: '6px 0',
        fontSize: bold ? 17 : 14,
        fontWeight: bold ? 700 : 400,
        color: muted ? PUB.muted : PUB.text,
        fontFamily: 'DM Sans, sans-serif',
      }}
    >
      <span>{label}</span>
      <span style={{ fontVariantNumeric: 'tabular-nums' }}>{value}</span>
    </div>
  )
}

// ─────────────────────────────────────────────────────────────────
// FeedbackWidget — rotează prin 3 întrebări, salvează în order_feedback
// ─────────────────────────────────────────────────────────────────
type FeedbackStep = 'payment' | 'service' | 'food' | 'complete'

interface FeedbackWidgetProps {
  orderId: string
  restaurantName: string
  googleReviewUrl: string | null
  accent: string
  sessionId?: string | null
  lang: string
  // Pe o comandă `closed` (Plan 2) plata NU a trecut prin aplicație — întrebarea
  // „cum a fost plata?" n-are obiect, deci OrderClosedScreen pornește de la servire.
  initialStep?: 'payment' | 'service'
}

export function FeedbackWidget({
  orderId,
  restaurantName,
  googleReviewUrl,
  accent,
  sessionId = null,
  lang,
  initialStep = 'payment',
}: FeedbackWidgetProps) {
  const [step, setStep] = useState<FeedbackStep>(initialStep)
  const [paymentRating, setPaymentRating] = useState<'up' | 'down' | null>(null)
  const [serviceRating, setServiceRating] = useState<number | null>(null)
  const [foodRating, setFoodRating] = useState<number | null>(null)
  const [negativeFeedback, setNegativeFeedback] = useState('')
  // O notă slabă deschide un câmp de comentariu: ca localul să afle ce a mers
  // prost. Câmpul NU decide cine vede linkul Google — vezi `showGoogleCTA`.
  const [negativeFor, setNegativeFor] = useState<'payment' | 'service' | 'food' | null>(null)

  async function saveFeedback(type: 'payment' | 'service' | 'food', rating: number, text?: string) {
    try {
      // RPC public (mig 043, session-gate în mig 094): comenzile de la masă
      // CER p_session_id valid — fără el serverul respinge feedback-ul.
      await supabase.rpc('submit_order_feedback', {
        p_order_id: orderId,
        p_feedback_type: type,
        p_rating: rating,
        p_comment: text || null,
        p_session_id: sessionId,
      })
    } catch (e) {
      // Silent — feedback e nice-to-have, nu blocăm flow-ul
      console.warn('feedback save failed:', e)
    }
  }

  function handlePayment(rating: 'up' | 'down') {
    setPaymentRating(rating)
    void saveFeedback('payment', rating === 'up' ? 5 : 1)
    if (rating === 'down') {
      setNegativeFor('payment')
    } else {
      setTimeout(() => setStep('service'), 600)
    }
  }

  function handleService(stars: number) {
    setServiceRating(stars)
    void saveFeedback('service', stars)
    if (stars <= 3) {
      setNegativeFor('service')
    } else {
      setTimeout(() => setStep('food'), 600)
    }
  }

  function handleFood(stars: number) {
    setFoodRating(stars)
    void saveFeedback('food', stars)
    if (stars <= 3) {
      setNegativeFor('food')
    } else {
      setTimeout(() => setStep('complete'), 600)
    }
  }

  function submitNegativeFeedback() {
    if (negativeFeedback.trim() && negativeFor) {
      const rating =
        negativeFor === 'payment' ? 1
        : negativeFor === 'service' ? (serviceRating ?? 1)
        : (foodRating ?? 1)
      void saveFeedback(negativeFor, rating, negativeFeedback.trim())
    }
    // După ce clientul și-a spus oful, nu-l mai plimbăm prin restul
    // întrebărilor — mulțumim și încheiem.
    setNegativeFor(null)
    setStep('complete')
  }

  // Linkul Google apare PENTRU TOȚI la finalul feedback-ului, indiferent de
  // note (audit v3, S0: filtrarea recenziilor după notă — „review gating" — e
  // interzisă de Google și făcea ca „feedback privat" să fie o promisiune goală).
  const safeReviewUrl = safeHttpUrl(googleReviewUrl)
  const showGoogleCTA = step === 'complete' && Boolean(safeReviewUrl)

  return (
    <div
      style={{
        background: '#FFFFFF',
        border: '1px solid #E8DFD0',
        borderRadius: 14,
        padding: 24,
        textAlign: 'center',
      }}
    >
      {/* Title */}
      <div
        style={{
          fontFamily: 'Fraunces, Georgia, serif',
          fontSize: 17,
          fontWeight: 700,
          color: PUB.text,
          marginBottom: 14,
        }}
      >
        {step === 'complete' ? T(lang, 'fb_thanks') : T(lang, 'fb_title')}
      </div>

      {/* Step: Payment */}
      {step === 'payment' && negativeFor === null && (
        <>
          <div style={{ fontSize: 14, color: PUB.muted, marginBottom: 18 }}>
            {T(lang, 'fb_ask_payment')}
          </div>
          <div style={{ display: 'flex', gap: 16, justifyContent: 'center' }}>
            <ThumbButton
              direction="down"
              active={paymentRating === 'down'}
              onClick={() => handlePayment('down')}
              lang={lang}
            />
            <ThumbButton
              direction="up"
              active={paymentRating === 'up'}
              onClick={() => handlePayment('up')}
              lang={lang}
            />
          </div>
        </>
      )}

      {/* Comentariu opțional la o notă slabă, indiferent de pas */}
      {negativeFor !== null && (
        <>
          <div style={{ fontSize: 14, color: PUB.muted, marginBottom: 14 }}>
            {T(lang, 'fb_negative')}
          </div>
          <textarea
            value={negativeFeedback}
            onChange={(e) => setNegativeFeedback(e.target.value)}
            placeholder={T(lang, 'fb_negative_placeholder')}
            rows={3}
            maxLength={500}
            style={{
              width: '100%',
              padding: 12,
              border: '1px solid #E8DFD0',
              borderRadius: 10,
              // 16px: sub 16px Safari pe iOS mărește pagina la focus.
              fontSize: 16,
              fontFamily: 'DM Sans, sans-serif',
              resize: 'none',
              outline: 'none',
              boxSizing: 'border-box',
              marginBottom: 12,
            }}
          />
          <button
            onClick={submitNegativeFeedback}
            style={{
              background: accent,
              color: readableTextOn(accent, PUB.text),
              border: 'none',
              borderRadius: 999,
              padding: '10px 24px',
              fontSize: 13,
              fontWeight: 600,
              cursor: 'pointer',
              fontFamily: 'DM Sans, sans-serif',
            }}
          >
            {T(lang, 'send')}
          </button>
        </>
      )}

      {/* Step: Service */}
      {step === 'service' && negativeFor === null && (
        <>
          <div style={{ fontSize: 14, color: PUB.muted, marginBottom: 18 }}>
            {T(lang, 'fb_ask_service')}
          </div>
          <StarRating value={serviceRating} onChange={handleService} accent={accent} lang={lang} />
        </>
      )}

      {/* Step: Food */}
      {step === 'food' && negativeFor === null && (
        <>
          <div style={{ fontSize: 14, color: PUB.muted, marginBottom: 18 }}>
            {T(lang, 'fb_ask_food')}
          </div>
          <StarRating value={foodRating} onChange={handleFood} accent={accent} lang={lang} />
        </>
      )}

      {/* Step: Complete + Google Review CTA */}
      {step === 'complete' && (
        <>
          {showGoogleCTA && safeReviewUrl ? (
            <>
              <div style={{ fontSize: 13, color: PUB.muted, marginBottom: 16, lineHeight: 1.5 }}>
                {T(lang, 'fb_google_text')} <strong>{restaurantName}</strong>.
              </div>
              <a
                href={safeReviewUrl}
                target="_blank"
                rel="noopener noreferrer"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 10,
                  border: `1.5px solid ${accent}`,
                  borderRadius: 999,
                  padding: '12px 20px',
                  textDecoration: 'none',
                  color: legibleOn(accent, '#FFFFFF'),
                  fontSize: 14,
                  fontWeight: 700,
                  fontFamily: 'DM Sans, sans-serif',
                  background: '#FFFFFF',
                  transition: 'all 0.15s',
                }}
              >
                <GoogleLogo />
                {T(lang, 'fb_google_button')}
              </a>
            </>
          ) : (
            <div style={{ fontSize: 13, color: PUB.muted }}>{T(lang, 'fb_thanks')}.</div>
          )}
        </>
      )}
    </div>
  )
}

// ─────────────────────────────────────────────────────────────────
// ThumbButton — buton thumb-up / thumb-down rotund
// ─────────────────────────────────────────────────────────────────
function ThumbButton({
  direction,
  active,
  onClick,
  lang,
}: {
  direction: 'up' | 'down'
  active: boolean
  onClick: () => void
  lang: string
}) {
  const color = direction === 'up' ? '#4CAF6E' : '#E25555'
  return (
    <button
      onClick={onClick}
      style={{
        width: 64,
        height: 64,
        borderRadius: '50%',
        border: `2px solid ${color}`,
        background: active ? color : 'transparent',
        cursor: 'pointer',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        // Butonul are doar pictogramă, deci conturul ei trece pragul de contrast.
        color: active ? readableTextOn(color, PUB.text) : legibleOn(color, '#FFFFFF'),
        transition: 'all 0.2s',
        transform: active ? 'scale(1.1)' : 'scale(1)',
      }}
      aria-label={direction === 'up' ? T(lang, 'fb_thumb_up') : T(lang, 'fb_thumb_down')}
    >
      <Icon name={direction === 'up' ? 'thumbsUp' : 'thumbsDown'} size={28} />
    </button>
  )
}

// ─────────────────────────────────────────────────────────────────
// StarRating — 5 stele clickable
// ─────────────────────────────────────────────────────────────────
function StarRating({
  value,
  onChange,
  accent,
  lang,
}: {
  value: number | null
  onChange: (v: number) => void
  accent: string
  lang: string
}) {
  const [hovered, setHovered] = useState<number | null>(null)
  return (
    <div style={{ display: 'flex', justifyContent: 'center', gap: 8 }}>
      {[1, 2, 3, 4, 5].map((n) => {
        const filled = (hovered ?? value ?? 0) >= n
        return (
          <button
            key={n}
            type="button"
            onClick={() => onChange(n)}
            onMouseEnter={() => setHovered(n)}
            onMouseLeave={() => setHovered(null)}
            aria-label={Tf(lang, 'fb_stars', { n })}
            style={{
              background: 'none',
              border: 'none',
              cursor: 'pointer',
              padding: 0,
              width: 38,
              height: 38,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              transition: 'transform 0.1s',
              transform: filled ? 'scale(1.05)' : 'scale(1)',
            }}
          >
            <svg viewBox="0 0 24 24" width="32" height="32">
              <path
                d="M12 2 L14.4 8.4 L21 9.2 L16 13.8 L17.3 20.5 L12 17.2 L6.7 20.5 L8 13.8 L3 9.2 L9.6 8.4 Z"
                fill={filled ? accent : 'none'}
                stroke={accent}
                strokeWidth="1.5"
                strokeLinejoin="round"
              />
            </svg>
          </button>
        )
      })}
    </div>
  )
}

function GoogleLogo() {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18">
      <path
        d="M17.64 9.205c0-.639-.057-1.252-.164-1.841H9v3.481h4.844a4.14 4.14 0 0 1-1.796 2.716v2.259h2.908c1.702-1.567 2.684-3.875 2.684-6.615z"
        fill="#4285F4"
      />
      <path
        d="M9 18c2.43 0 4.467-.806 5.956-2.18l-2.908-2.259c-.806.54-1.837.86-3.048.86-2.344 0-4.328-1.584-5.036-3.711H.957v2.332A8.997 8.997 0 0 0 9 18z"
        fill="#34A853"
      />
      <path
        d="M3.964 10.71A5.41 5.41 0 0 1 3.682 9c0-.593.102-1.17.282-1.71V4.958H.957A8.996 8.996 0 0 0 0 9c0 1.452.348 2.827.957 4.042l3.007-2.332z"
        fill="#FBBC05"
      />
      <path
        d="M9 3.58c1.321 0 2.508.454 3.44 1.345l2.582-2.58C13.463.891 11.426 0 9 0A8.997 8.997 0 0 0 .957 4.958L3.964 7.29C4.672 5.163 6.656 3.58 9 3.58z"
        fill="#EA4335"
      />
    </svg>
  )
}

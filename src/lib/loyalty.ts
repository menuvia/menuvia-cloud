// ─────────────────────────────────────────────────────────────
// loyalty.ts — clientul pentru Loyalty v1 (mig 226).
// Identitate = hibrid A+B (docs/LOYALTY.md): un card anonim per browser
// (anon_id în localStorage) + telefon OPȚIONAL care upgrade-ază wallet-ul
// server-side. Telefonul nu părăsește clientul decât spre RPC (unde e
// stocat DOAR ca md5); local îl ținem ca să-l retrimitem la comenzile
// următoare fără să-l mai ceară.
//
// Din mig 337 (lotul C8c): telefonul se salvează în E.164 (PhoneInput +
// toE164 — un „07…” străin nu mai cade pe portofelul unui român), iar cardul
// găsit pe telefon se citește de pe ALT dispozitiv doar cu codul cardului
// (`short_code`), păstrat local după ce serverul l-a confirmat — PER
// RESTAURANT: portofelele și codurile sunt per local (uq pe restaurant_id +
// short_code), deci codul de la A nu are ce căuta la B și nu ascunde intrarea
// codului lui B.
// ─────────────────────────────────────────────────────────────
import { supabase } from './supabase'

const ANON_KEY = 'menuvia_loyalty_anon_id'
const PHONE_KEY = 'menuvia_loyalty_phone'
const CODE_KEY_PREFIX = 'menuvia_loyalty_code:'

function codeKey(restaurantId: string): string {
  return CODE_KEY_PREFIX + restaurantId
}

// ID anonim persistent per browser (cardul digital). Generat o singură dată;
// respectă regexul server-side ^[A-Za-z0-9_-]{8,64}$.
export function getLoyaltyAnonId(): string | null {
  try {
    let id = localStorage.getItem(ANON_KEY)
    if (!id || !/^[A-Za-z0-9_-]{8,64}$/.test(id)) {
      id = crypto.randomUUID().replace(/-/g, '')
      localStorage.setItem(ANON_KEY, id)
    }
    return id
  } catch {
    // Private mode: fără persistență → cardul nu poate exista pe device.
    return null
  }
}

export function getStoredLoyaltyPhone(): string {
  try {
    return localStorage.getItem(PHONE_KEY) ?? ''
  } catch {
    return ''
  }
}

export function storeLoyaltyPhone(phone: string): void {
  try {
    if (phone.trim()) localStorage.setItem(PHONE_KEY, phone.trim())
    else localStorage.removeItem(PHONE_KEY)
  } catch {
    /* private mode — merge și fără */
  }
}

/** Codul cardului (6 caractere, majuscule) sau '' — forma comparată de server. */
export function normalizeLoyaltyCode(raw: string): string {
  return raw.replace(/\s/g, '').toUpperCase()
}

export function getStoredLoyaltyCode(restaurantId: string): string {
  try {
    return localStorage.getItem(codeKey(restaurantId)) ?? ''
  } catch {
    return ''
  }
}

export function storeLoyaltyCode(restaurantId: string, code: string): void {
  try {
    const c = normalizeLoyaltyCode(code)
    if (c) localStorage.setItem(codeKey(restaurantId), c)
    else localStorage.removeItem(codeKey(restaurantId))
  } catch {
    /* private mode — merge și fără */
  }
}

export interface LoyaltyState {
  enabled: boolean
  points_per_leu?: number
  reward_threshold?: number
  reward_description?: string
  points?: number
  short_code?: string | null
  reward_available?: boolean
  // mig 258: peste plafonul anti-enumerare (40/5 min per token de masă) RPC-ul
  // întoarce {enabled:true, rate_limited:true} FĂRĂ puncte/cod — UI-ul nu
  // randează cardul (altfel apărea „0 / ” și „Strânge  puncte .”, audit v3 FC-07).
  rate_limited?: boolean
}

// Bază fără mig 337: parametrul nou nu există → PGRST202. Reîncercăm O DATĂ pe
// contractul vechi, ca un client deployat înaintea migrației să nu piardă
// cardul (tiparul `createReservationPublic`).
async function rpcWithCode<T>(
  fn: string,
  args: Record<string, unknown>,
  code: string,
): Promise<{ data: T | null; error: { code?: string; message: string } | null }> {
  const first = await supabase.rpc(fn, code ? { ...args, p_short_code: code } : args)
  if (first.error?.code === 'PGRST202' && code) {
    const second = await supabase.rpc(fn, args)
    return { data: second.data as T | null, error: second.error }
  }
  return { data: first.data as T | null, error: first.error }
}

// Starea cardului pentru meniul QR. `null` = eroare de rețea/RPC nedeployat
// (UI-ul ascunde secțiunea, fără zgomot) — distinct de {enabled:false}.
// `code` suprascrie codul păstrat (verificarea unui cod tocmai tastat).
// `phone` = numărul tocmai CONFIRMAT de oaspete: pleacă explicit spre RPC, iar
// localStorage rămâne doar persistență/fallback — cu un storage care ARUNCĂ
// (Safari „Block All Cookies”, clasa RESID-15) recitirea dădea `p_phone: null`
// și un cod CORECT ieșea „nu se potrivește”.
export async function fetchLoyaltyState(
  qrTokenId: string,
  restaurantId: string,
  code?: string,
  phone?: string,
): Promise<LoyaltyState | null> {
  const { data, error } = await rpcWithCode<LoyaltyState>(
    'get_loyalty_state',
    {
      p_qr_token_id: qrTokenId,
      p_anon_id: getLoyaltyAnonId(),
      p_phone: phone?.trim() || getStoredLoyaltyPhone() || null,
    },
    normalizeLoyaltyCode(code ?? getStoredLoyaltyCode(restaurantId)),
  )
  if (error) {
    console.warn('[loyalty] fetchLoyaltyState:', error.code, error.message)
    return null
  }
  return data
}

// Leagă o comandă proaspăt creată de wallet (creează/upgrade-ază wallet-ul).
// Best-effort: eșecul nu are voie să afecteze fluxul de comandă.
// `phone`/`code` = identitatea confirmată în forma de card (QrMenuPage o ține
// în memorie): cu un storage care ARUNCĂ (RESID-15) recitirea dădea null pe
// ambele, iar comanda nu se lega de wallet-ul tocmai regăsit — fără puncte.
export async function attachOrderToLoyalty(
  orderId: string,
  qrTokenId: string,
  restaurantId: string,
  phone?: string,
  code?: string,
): Promise<{ ok: boolean; points?: number; short_code?: string }> {
  const { data, error } = await rpcWithCode<{ ok: boolean; points?: number; short_code?: string }>(
    'loyalty_attach_order',
    {
      p_order_id: orderId,
      p_qr_token_id: qrTokenId,
      p_anon_id: getLoyaltyAnonId(),
      p_phone: phone?.trim() || getStoredLoyaltyPhone() || null,
    },
    code ? normalizeLoyaltyCode(code) : getStoredLoyaltyCode(restaurantId),
  )
  if (error || !data) {
    if (error) console.warn('[loyalty] attachOrder:', error.code, error.message)
    return { ok: false }
  }
  return data
}

// Staff-only: răscumpără recompensa pe codul scurt al cardului clientului.
export async function redeemLoyaltyReward(
  restaurantId: string,
  code: string,
): Promise<{ ok: boolean; reason?: string; reward_description?: string; points_left?: number; points?: number; threshold?: number }> {
  const { data, error } = await supabase.rpc('redeem_loyalty_reward', {
    p_restaurant_id: restaurantId,
    p_code: code.trim(),
  })
  if (error) throw new Error(error.message)
  return data as {
    ok: boolean
    reason?: string
    reward_description?: string
    points_left?: number
    points?: number
    threshold?: number
  }
}

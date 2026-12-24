// founder.ts — client tipizat pentru RPC-urile de platform admin (mig 186)
// + mecanica „mod fondator" (intră pe contul unui restaurant).
//
// Mod fondator: FounderPage scrie id-ul restaurantului țintă în localStorage
// și navighează la /dashboard. RestaurantContext + useRestaurants detectează
// cheia și încarcă restaurantul țintă (RLS-ul lasă platform admin-ul prin
// is_member/is_admin, extinse în mig 186). Bannerul din DashboardPage arată
// clar pe ce cont ești; „Ieși" curăță cheia și revine la /founder.
import { supabase } from './supabase'

// ── Mod fondator (localStorage) ──────────────────────────────
const FOUNDER_VIEW_KEY = 'menuvia_founder_view'
// Originea vizitei ('founder' | 'afiliat'), consemnată la intrare și legată
// de același proprietar ca restaurantul. Dă eticheta bannerului și ținta
// „Ieși”: rolul activ NU e un semnal bun pentru asta, fiindcă pe o eroare a
// lui my_role cade fail-closed pe `partner` și ar trimite fondatorul la
// /afiliat (recenzie CodeRabbit pe #331).
const FOUNDER_VIEW_FROM_KEY = 'menuvia_founder_view_from'
// Contul care a cerut vizita. Cheile sunt în localStorage, deci supraviețuiesc
// unei delogări într-un tab și unei sesiuni noi deschise dintr-un link (magic
// link, confirmare de email) — cazuri în care RestaurantContext nu vede o
// schimbare de identitate. Fără proprietar, vizita unui cont putea fi reluată
// pe ALT cont din același browser (raportul fondatorului, 02.11.2026).
const FOUNDER_VIEW_UID_KEY = 'menuvia_founder_view_uid'

export type FounderViewOrigin = 'founder' | 'afiliat'

/**
 * Restaurantul vizitat de `userId`, sau null. O cheie scrisă de alt cont (sau
 * fără proprietar, de o versiune veche a clientului) se ȘTERGE și nu se
 * folosește — fail-closed: fondatorul reintră din /founder.
 */
export function getFounderView(userId: string | null | undefined): string | null {
  try {
    const restaurantId = localStorage.getItem(FOUNDER_VIEW_KEY)
    if (restaurantId == null) return null
    const owner = localStorage.getItem(FOUNDER_VIEW_UID_KEY)
    if (!userId || owner !== userId) {
      clearFounderView()
      return null
    }
    return restaurantId
  } catch {
    return null
  }
}

/** Originea vizitei curente a lui `userId`, sau null (fără vizită / altul). */
export function getFounderViewOrigin(userId: string | null | undefined): FounderViewOrigin | null {
  if (getFounderView(userId) == null) return null
  try {
    const v = localStorage.getItem(FOUNDER_VIEW_FROM_KEY)
    return v === 'founder' || v === 'afiliat' ? v : null
  } catch {
    return null
  }
}

/**
 * Scrie cheile vizitei, legate de contul `uid`. Folosită la intrare
 * (`enterFounderView`) și la întoarcerea pe restaurantul vizitat din selector
 * (`RestaurantContext.setActive`) — o singură listă de chei.
 */
export function storeFounderView(
  restaurantId: string,
  origin: FounderViewOrigin | null,
  uid: string,
): void {
  try {
    localStorage.setItem(FOUNDER_VIEW_KEY, restaurantId)
    if (origin) localStorage.setItem(FOUNDER_VIEW_FROM_KEY, origin)
    localStorage.setItem(FOUNDER_VIEW_UID_KEY, uid)
  } catch {
    /* private mode — modul fondator nu poate persista */
  }
}

/**
 * Deschide vizita și navighează la /dashboard. Întoarce `false` (fără
 * navigare) când nu există sesiune sau citirea ei eșuează: o cheie fără
 * proprietar n-ar fi folosită oricum, iar apelantul își reactivează butonul.
 */
export async function enterFounderView(
  restaurantId: string,
  origin: FounderViewOrigin = 'founder',
): Promise<boolean> {
  // Proprietarul vizitei, din sesiunea locală (fără rețea).
  const uid = await supabase.auth
    .getSession()
    .then(({ data }) => data.session?.user.id ?? null)
    .catch(() => null)
  if (!uid) return false
  storeFounderView(restaurantId, origin, uid)
  // Vizita se înregistrează în audit (mig 187) — best-effort: erorile vin în
  // {error} (supabase-js nu aruncă), iar un request agățat nu are voie să
  // blocheze intrarea la nesfârșit → race cu un timeout scurt.
  try {
    await Promise.race([
      supabase.rpc('log_partner_visit', { p_restaurant_id: restaurantId }),
      new Promise((resolve) => setTimeout(resolve, 2000)),
    ])
  } catch {
    /* best-effort — navigăm oricum */
  }
  window.location.href = '/dashboard'
  return true
}

// target: /founder pentru fondator, /afiliat pentru partener.
export function exitFounderView(target: string = '/founder'): void {
  clearFounderView()
  window.location.href = target
}

export function clearFounderView(): void {
  try {
    localStorage.removeItem(FOUNDER_VIEW_KEY)
    localStorage.removeItem(FOUNDER_VIEW_FROM_KEY)
    localStorage.removeItem(FOUNDER_VIEW_UID_KEY)
  } catch {
    /* ignore */
  }
}

// ── Tipuri răspunsuri RPC ────────────────────────────────────
export interface PlatformOverview {
  restaurants_total: number
  restaurants_active: number
  restaurants_by_plan: Record<string, number>
  orders_today: number
  reservations_today: number
  emails_failed: number
  invoices_failed: number
  payouts_open: number
  health_critical: number
}

export interface AdminRestaurantRow {
  restaurant_id: string
  name: string
  slug: string
  city: string | null
  is_active: boolean
  plan: string
  owner_email: string
  health_score: number | null
  health_trend: string | null
  orders_7d: number
  created_at: string
}

export interface AdminHealthRow {
  restaurant_id: string
  restaurant_name: string
  score: number
  trend: string | null
  score_login: number
  score_orders: number
  score_team: number
  score_tickets: number
  score_engagement: number
  computed_at: string
}

export interface AdminEmailFailure {
  id: string
  recipient_email: string
  template_kind: string
  failed_attempts: number
  last_error: string | null
  scheduled_for: string
  created_at: string
}

export interface AdminInvoiceFailure {
  id: string
  restaurant_id: string
  restaurant_name: string
  customer_name: string
  total_with_vat: number
  currency: string
  failed_attempts: number
  last_error: string | null
  created_at: string
}

export interface AdminPayoutRow {
  id: string
  affiliate_id: string
  // mig 295: NULL după ștergerea GDPR a afiliatului (profilul a plecat,
  // payout-ul rămâne — evidență fiscală).
  affiliate_email: string | null
  status: string
  gross_cents: number
  currency: string
  invoice_number: string | null
  wise_transfer_id: string | null
  failure_reason: string | null
  paid_at: string | null
  created_at: string
  // mig 294: ciclul de plată + profilul de plată (doar fondatorul îl primește).
  // Opționale: o bază fără 294 nu le întoarce (deploy înaintea migrației).
  period_month?: string
  invoice_matched_at?: string | null
  payment_method?: PayoutPaymentMethod | null
  payment_reference?: string | null
  updated_at?: string
  payee_name?: string | null
  payee_legal_form?: string | null
  payee_cui?: string | null
  payee_iban?: string | null
  payee_profile_updated_at?: string | null
  // mig 295: afiliatul și-a șters contul (GDPR) — email/IBAN golite.
  affiliate_erased?: boolean
  affiliate_erased_at?: string | null
}

// mig 294: referința bancară generică (Wise e doar una dintre metode).
export type PayoutPaymentMethod = 'wise' | 'bank_transfer' | 'other'

export interface AdminPayoutBatchResult {
  ok: boolean
  reason?: string
  error?: string
  created?: number
  skipped?: number
  errors?: unknown[]
}

export interface AdminAffiliateRestaurant {
  restaurant_id: string
  name: string
  slug: string
  plan: string
  is_active: boolean
}

export interface AdminAffiliateRow {
  affiliate_id: string
  // mig 295: NULL după ștergerea GDPR (rândul de afiliat rămâne — ledger,
  // payout-uri); `erased_at` spune de ce.
  email: string | null
  full_name: string | null
  referral_code: string
  status: string
  parent_affiliate_id: string | null
  balance_ron_cents: number
  restaurants: AdminAffiliateRestaurant[]
  created_at: string
  // Comisioane (mig 188) — OPȚIONALE: frontend-ul poate ajunge în producție
  // înaintea migrației; UI afișează „—" când lipsesc.
  setup_bps?: number
  recurring_bps?: number
  cascade_bps?: number
  recurring_cap_months?: number
  // Datele cererii (mig 224) — pentru interviul telefonic. Tot opționale
  // (FE poate ajunge înaintea migrației).
  phone?: string | null
  application_note?: string | null
  reviewed_at?: string | null
  // White-label v1 (mig 236) — tot opționale (FE înaintea migrației).
  brand_domain?: string | null
  brand_name?: string | null
  brand_logo_url?: string | null
  // mig 295: tombstone GDPR. Opțional (FE înaintea migrației).
  erased_at?: string | null
  // mig 304: rolul în rețeaua pe invitații; NULL = program public / afiliat vechi.
  // Proiectat de `admin_list_affiliates` din mig 305 (cheia e MEREU prezentă,
  // cu `null` JSON pe programul public). Rămâne OPȚIONAL fiindcă FE poate ajunge
  // înaintea migrației: câmpul ABSENT = rol necunoscut — lista „Rețeaua” nu-l
  // ghicește din părinte. Nu există parser: valoarea se validează la citire
  // (`networkRoleOf` din lib/salesInviteFlow.ts acceptă DOAR 'head' / 'agent' /
  // null; orice altceva = necunoscut, deci niciodată „Șef”).
  sales_role?: 'head' | 'agent' | null
}

export interface AdminAuditRow {
  id: string
  // NULL când contul actorului a fost șters (GDPR, mig 307): rândul de jurnal
  // rămâne, fără legătură spre profil.
  actor_email: string | null
  actor_kind: string
  restaurant_id: string | null
  restaurant_name: string | null
  action: string
  details: Record<string, unknown>
  created_at: string
  // mig 307 — opționale: clientul poate rula înaintea migrației.
  actor_erased?: boolean
  actor_erased_at?: string | null
}

export interface AdminActionResult {
  ok: boolean
  error?: string
  // admin_review_affiliate (mig 224) refuză cu `reason` (not_found /
  // not_reviewable), nu cu `error` — consumatorii trebuie să mapeze ambele.
  reason?: string
  status?: string
  old_plan?: string
  new_plan?: string
}

// ── Apeluri RPC ──────────────────────────────────────────────
async function rpcJson<T>(fn: string, args?: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args)
  if (error) throw new Error(error.message)
  return data as T
}

export function getPlatformOverview(): Promise<PlatformOverview> {
  return rpcJson<PlatformOverview>('admin_platform_overview')
}

export function listRestaurants(): Promise<AdminRestaurantRow[]> {
  return rpcJson<AdminRestaurantRow[]>('admin_list_restaurants')
}

export function listHealth(): Promise<AdminHealthRow[]> {
  return rpcJson<AdminHealthRow[]>('admin_list_health')
}

export function listEmailFailures(): Promise<AdminEmailFailure[]> {
  return rpcJson<AdminEmailFailure[]>('admin_list_email_failures')
}

export function retryEmail(id: string): Promise<AdminActionResult> {
  return rpcJson<AdminActionResult>('admin_retry_email', { p_id: id })
}

export function listInvoiceFailures(): Promise<AdminInvoiceFailure[]> {
  return rpcJson<AdminInvoiceFailure[]>('admin_list_invoice_failures')
}

export function retryInvoice(id: string): Promise<AdminActionResult> {
  return rpcJson<AdminActionResult>('admin_retry_invoice', { p_id: id })
}

export function listPayouts(): Promise<AdminPayoutRow[]> {
  return rpcJson<AdminPayoutRow[]>('admin_list_payouts')
}

// ── Tranzițiile payout-ului (mig 294) ──────────────────────────
// Fiecare întoarce {ok:false, reason, error} pe refuz de business; un
// non-fondator primește excepție (42501) → rpcJson aruncă.
export function markPayoutPaid(id: string, paymentReference?: string): Promise<AdminActionResult> {
  return rpcJson<AdminActionResult>('admin_mark_payout_paid', {
    p_id: id,
    p_payment_reference: paymentReference ?? null,
  })
}

export function requestPayoutInvoice(id: string): Promise<AdminActionResult> {
  return rpcJson<AdminActionResult>('admin_payout_request_invoice', { p_id: id })
}

export function matchPayoutInvoice(id: string, invoiceNumber: string): Promise<AdminActionResult> {
  return rpcJson<AdminActionResult>('admin_payout_match_invoice', {
    p_id: id,
    p_invoice_number: invoiceNumber,
  })
}

export function startPayoutTransfer(
  id: string,
  method: PayoutPaymentMethod,
  reference: string,
): Promise<AdminActionResult> {
  return rpcJson<AdminActionResult>('admin_payout_start_transfer', {
    p_id: id,
    p_payment_method: method,
    p_payment_reference: reference,
  })
}

export function holdPayout(id: string, reason: string): Promise<AdminActionResult> {
  return rpcJson<AdminActionResult>('admin_payout_hold', { p_id: id, p_reason: reason })
}

export function failPayout(id: string, reason: string): Promise<AdminActionResult> {
  return rpcJson<AdminActionResult>('admin_payout_mark_failed', { p_id: id, p_reason: reason })
}

// `moneyReturned` = fondatorul a confirmat EXPLICIT (după extras) că banii unui
// transfer eșuat CU referință NU au ajuns / s-au întors în cont. Serverul o
// cere pe `failed` cu referință (`money_return_unconfirmed`, mig 294) — fără
// ea, anularea ar elibera suma pentru o plată nouă (plată dublă). Pe celelalte
// stări parametrul NU se trimite deloc.
export function cancelPayout(
  id: string,
  reason: string,
  moneyReturned = false,
): Promise<AdminActionResult> {
  const args: Record<string, unknown> = { p_id: id, p_reason: reason }
  if (moneyReturned) args.p_money_returned = true
  return rpcJson<AdminActionResult>('admin_payout_cancel', args)
}

// periodMonth = 'YYYY-MM-01' (prima zi a lunii, ora României).
export function runPayoutBatch(periodMonth: string): Promise<AdminPayoutBatchResult> {
  return rpcJson<AdminPayoutBatchResult>('admin_run_payout_batch', { p_period_month: periodMonth })
}

export function listAffiliates(): Promise<AdminAffiliateRow[]> {
  return rpcJson<AdminAffiliateRow[]>('admin_list_affiliates')
}

// Decizia pe o cerere de afiliere (mig 224): aprobă (→active) sau respinge
// (→rejected). Doar cererile pending/rejected sunt „reviewable" — suspendarea
// și închiderea sunt mecanisme separate.
// mig 295: cu programul ÎNCHIS aprobarea întoarce `program_closed`, iar
// fondatorul poate forța explicit cu `override` (consemnat în audit).
export function reviewAffiliate(
  affiliateId: string,
  approve: boolean,
  override = false,
): Promise<AdminActionResult> {
  return rpcJson<AdminActionResult>('admin_review_affiliate', {
    p_affiliate_id: affiliateId,
    p_approve: approve,
    p_override: override,
  })
}

// ── Programul de afiliere deschis/închis (mig 295) ───────────────────────
export function getAffiliateProgramStatus(): Promise<{ open: boolean }> {
  return rpcJson<{ open: boolean }>('get_affiliate_program_status')
}

export function setAffiliateProgramOpen(open: boolean): Promise<AdminActionResult> {
  return rpcJson<AdminActionResult>('admin_set_affiliate_program_open', { p_open: open })
}

export function setRestaurantPlan(restaurantId: string, plan: string): Promise<AdminActionResult> {
  return rpcJson<AdminActionResult>('admin_set_restaurant_plan', {
    p_restaurant_id: restaurantId,
    p_plan: plan,
  })
}

export function toggleRestaurantActive(
  restaurantId: string,
  active: boolean,
): Promise<AdminActionResult> {
  return rpcJson<AdminActionResult>('admin_toggle_restaurant_active', {
    p_restaurant_id: restaurantId,
    p_active: active,
  })
}

export function listAuditLog(limit = 100): Promise<AdminAuditRow[]> {
  return rpcJson<AdminAuditRow[]>('admin_list_audit_log', { p_limit: limit })
}

// ── Comisioane afiliat (mig 188) ─────────────────────────────
export interface AffiliateCommissionDefaults {
  ok: boolean
  setup_bps: number
  recurring_bps: number
  cascade_bps: number
  recurring_cap_months: number
  updated_at: string | null
}

export interface CommissionInput {
  setupBps: number
  recurringBps: number
  cascadeBps: number
  capMonths: number
}

export function getAffiliateDefaults(): Promise<AffiliateCommissionDefaults> {
  return rpcJson<AffiliateCommissionDefaults>('admin_get_affiliate_defaults')
}

export function setAffiliateDefaults(v: CommissionInput): Promise<AdminActionResult> {
  return rpcJson<AdminActionResult>('admin_set_affiliate_defaults', {
    p_setup_bps: v.setupBps,
    p_recurring_bps: v.recurringBps,
    p_cascade_bps: v.cascadeBps,
    p_cap_months: v.capMonths,
  })
}

export function setAffiliateCommission(
  affiliateId: string,
  v: CommissionInput,
): Promise<AdminActionResult> {
  return rpcJson<AdminActionResult>('admin_set_affiliate_commission', {
    p_affiliate_id: affiliateId,
    p_setup_bps: v.setupBps,
    p_recurring_bps: v.recurringBps,
    p_cascade_bps: v.cascadeBps,
    p_cap_months: v.capMonths,
  })
}

export function applyDefaultsToAllAffiliates(): Promise<
  AdminActionResult & { updated_count?: number }
> {
  return rpcJson<AdminActionResult & { updated_count?: number }>(
    'admin_apply_defaults_to_all_affiliates',
  )
}

// ── White-label v1 (mig 236) ──────────────────────────────────────────
export function setAffiliateBranding(
  affiliateId: string,
  domain: string | null,
  name: string | null,
  logoUrl: string | null,
): Promise<AdminActionResult & { brand_domain?: string | null }> {
  return rpcJson<AdminActionResult & { brand_domain?: string | null }>(
    'admin_set_affiliate_branding',
    {
      p_affiliate_id: affiliateId,
      p_domain: domain,
      p_name: name,
      p_logo_url: logoUrl,
    },
  )
}

// ── Benchmark lunar (mig 237) ─────────────────────────────────────────
export interface BenchmarkRow {
  restaurant_id: string
  name: string
  slug: string
  plan: string
  orders: number
  qr_share_pct: number | null
  // Banii sunt null pe planurile fără fiscal_receipt (regula de aur).
  revenue: number | null
  avg_ticket: number | null
}

export interface MonthlyBenchmark {
  month: string
  platform: {
    restaurants: number
    restaurants_with_orders: number
    avg_orders: number
    median_orders: number
    avg_qr_share_pct: number
    avg_revenue_fiscal: number
    median_revenue_fiscal: number
  }
  rows: BenchmarkRow[]
}

export function getMonthlyBenchmark(month?: string): Promise<MonthlyBenchmark> {
  // month = 'YYYY-MM' → prima zi a lunii; absent = luna curentă.
  return rpcJson<MonthlyBenchmark>(
    'admin_monthly_benchmark',
    month ? { p_month: `${month}-01` } : { p_month: null },
  )
}

// ── Acces partener (afiliați → restaurantele atribuite lor, mig 187) ──
export interface PartnerRestaurant {
  restaurant_id: string
  name: string
  slug: string
  city: string | null
  is_active: boolean
  plan: string
}

// Starea accesului de partener (mig 286, calculată în DB de partner_access_state):
// none → requested (cerere) → granted (owner a acordat) → revoked (revocat).
export type PartnerAccessState = 'none' | 'requested' | 'granted' | 'revoked'

export interface PartnerAccessRow {
  attribution_id: string
  affiliate_email: string
  affiliate_name: string | null
  revoked_at: string | null
  requested_at: string | null
  consented_at: string | null
  state: PartnerAccessState
}

// Atribuirile afiliatului logat + starea accesului (list_partner_attributions).
// `restaurants` (cu id) e ne-gol DOAR când accesul e acordat.
export interface PartnerAttribution {
  attribution_id: string
  status: string
  state: PartnerAccessState
  requested_at: string | null
  consented_at: string | null
  revoked_at: string | null
  restaurant_names: string[]
  restaurants: {
    restaurant_id: string
    name: string
    city: string | null
    is_active: boolean
  }[]
}

export function listPartnerRestaurants(): Promise<PartnerRestaurant[]> {
  return rpcJson<PartnerRestaurant[]>('list_partner_restaurants')
}

export function getPartnerAccess(restaurantId: string): Promise<PartnerAccessRow[]> {
  return rpcJson<PartnerAccessRow[]>('get_partner_access', { p_restaurant_id: restaurantId })
}

export function listPartnerAttributions(): Promise<PartnerAttribution[]> {
  return rpcJson<PartnerAttribution[]>('list_partner_attributions')
}

// Afiliatul cere accesul (nu îl primește singur — decide ownerul).
export function requestPartnerAccess(attributionId: string): Promise<AdminActionResult> {
  return rpcJson<AdminActionResult>('request_partner_access', { p_attribution_id: attributionId })
}

// Ownerul/managerul acordă accesul pe meniu + mese/QR.
export function grantPartnerAccess(attributionId: string): Promise<AdminActionResult> {
  return rpcJson<AdminActionResult>('grant_partner_access', { p_attribution_id: attributionId })
}

// Ownerul/managerul revocă un acces acordat sau refuză o cerere.
export function revokePartnerAccess(attributionId: string): Promise<AdminActionResult> {
  return rpcJson<AdminActionResult>('revoke_partner_access', { p_attribution_id: attributionId })
}

export function revokeAffiliateAccess(restaurantId: string): Promise<AdminActionResult> {
  return rpcJson<AdminActionResult>('revoke_affiliate_access', { p_restaurant_id: restaurantId })
}

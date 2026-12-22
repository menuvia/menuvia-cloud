// netlify/functions/oblio-generator.js
// Cron-triggered: procesează coada `invoices` cu status='queued'. Cadența e în
// netlify.toml (sursa UNICĂ — azi `*/15`, regimul de avarie; vezi comentariul
// de acolo), nu aici.
//
// Flux:
//   1. Claim până la 5 facturi din coadă (skip-locked atomic via RPC)
//   2. Pentru fiecare: autentificare Oblio → POST /api/docs/invoice
//   3. Pe succes: mark_issued cu series + number + link PDF
//   4. Pe eșec înainte de POST sau pe un refuz explicit al Oblio: mark_failed,
//      retry până la 3 ori cu backoff. Pe ORICE alt eșec de la POST încolo:
//      mark_ambiguous (terminal, fără retry automat) — vezi provesNotCreated
//
// Oblio API docs: https://www.oblio.eu/api
//   Auth: POST /api/authorize/token cu {client_id: api_email, client_secret: api_secret}
//         → returnează access_token (Bearer)
//   Create invoice: POST /api/docs/invoice cu JSON
//         → returnează {status, statusMessage, data: {seriesName, number, link, einvoice, token}}

const { createClient } = require('@supabase/supabase-js')

const OBLIO_BASE = 'https://www.oblio.eu/api'
const OBLIO_TEST_BASE = 'https://test.oblio.eu/api'  // sandbox dacă există

const FETCH_TIMEOUT_MS = 9000

// OPT-R2: tokenCache la nivel de MODUL — pe VPS (proces Node persistent) și
// între invocări Netlify calde, token-ul Oblio (expiră ~3600s) se refolosește
// în loc de re-autentificare la fiecare rulare cron (2 min). Evicția pe 401
// (rotație de api_secret) se auto-corectează la primul apel.
const tokenCache = new Map()

// Fetch cu timeout explicit via AbortController — un Oblio agățat nu trebuie
// să blocheze cron-ul (rulează la fiecare 2 min) peste durata funcției Netlify.
async function fetchWithTimeout(url, options) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)
  try {
    return await fetch(url, { ...options, signal: controller.signal })
  } finally {
    clearTimeout(timer)
  }
}

// ── Ce DOVEDEȘTE că factura nu s-a creat ──────────────────────
// Un POST reluat automat peste o factură deja creată = DUPLICAT fiscal real (Oblio
// nu deduplică pe internalNote). De aceea, de la POST încolo, singurul eșec care se
// reia singur e un RĂSPUNS de la Oblio care dovedește refuzul; restul e ambiguu.
// Regula nu se uită la TEXTUL erorii: mesajele de rețea diferă între runtime-uri
// (undici/Node, workerd), iar unul necunoscut era luat drept eșec clar și reluat.

// Eroarea unui răspuns HTTP primit ÎNTREG de la Oblio. `refused` = răspunsul
// dovedește că factura nu s-a creat. Orice altă eroare (abort, timeout, conexiune
// căzută, corp necitit) nu e de tipul ăsta, deci nu poate trece drept refuz.
class OblioResponseError extends Error {
  constructor(message, { httpStatus, refused }) {
    super(message)
    this.name = 'OblioResponseError'
    this.httpStatus = httpStatus
    this.refused = refused
  }
}

// 4xx = cererea a fost respinsă, nu executată (validare, credențiale, limită de rată).
// 408 e excepția: spune că serverul a renunțat să aștepte, nu că n-a făcut nimic.
const isRefusalCode = (code) => code >= 400 && code < 500 && code !== 408

/**
 * Decide dacă un răspuns nereușit al Oblio dovedește că factura NU s-a creat.
 *   - 4xx → da (refuz), fie ca status HTTP, fie ca `status` în JSON-ul unui 2xx;
 *   - 5xx → NU: serverul a căzut în timpul lucrului sau un proxy a renunțat să
 *     aștepte (502/504), iar documentul putea fi deja salvat;
 *   - 2xx fără număr de factură (corp gol, HTML, JSON trunchiat, „Success" fără
 *     date) → NU: cererea a fost acceptată, doar confirmarea lipsește;
 *   - răspuns care se contrazice (număr de factură prezent, HTTP și JSON cu
 *     verdicte diferite) sau venit după o redirectare (statusul e al altei cereri,
 *     nu al POST-ului) → NU.
 * @param {{ok: boolean, status: number, redirected?: boolean}} res răspunsul HTTP
 * @param {unknown} data corpul interpretat ca JSON
 * @param {boolean} hasNumber corpul poartă un număr de factură
 * @returns {boolean}
 */
function provesNotCreated(res, data, hasNumber) {
  if (hasNumber || res.redirected) return false
  const inBody = data?.status == null ? NaN : Number(data.status)
  if (res.ok) return isRefusalCode(inBody)
  return isRefusalCode(res.status) && (!Number.isFinite(inBody) || isRefusalCode(inBody))
}

exports.handler = async () => {
  const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = process.env
  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
    return { statusCode: 500, body: 'Missing env' }
  }

  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)

  // Claim queue
  const { data: queued, error } = await supabase.rpc('bridge_oblio_get_queued', { p_limit: 5 })

  if (error) {
    console.error('[oblio] Claim failed:', error.message)
    return { statusCode: 500, body: error.message }
  }

  if (!queued || queued.length === 0) {
    return { statusCode: 200, body: 'No queued invoices' }
  }

  let issued = 0, failed = 0

  for (const inv of queued) {
    // Faza contează pentru clasificarea eșecului: DOAR erorile de la POST încolo
    // (factura POATE fi creată la Oblio) pot fi „ambigue"/terminale. Erorile de
    // dinainte de POST (auth token, fetch order/linii) NU pot lăsa o factură la
    // Oblio → sunt SIGUR retryabile (nu bloca facturi legitime pe un blip de rețea).
    let postAttempted = false
    try {
      // Get / refresh access token — cache-uit cu expirare; re-autentificăm
      // proactiv dacă tokenul curent a expirat (sau e pe cale să expire).
      const tokenCacheKey = `${inv.api_email}:${inv.test_mode}`
      let cached = tokenCache.get(tokenCacheKey)
      if (!cached || Date.now() >= cached.expiresAt) {
        cached = await getOblioToken(inv.api_email, inv.api_secret, inv.test_mode)
        tokenCache.set(tokenCacheKey, cached)
      }
      const token = cached.token

      // Fetch order details for line items
      const lineItems = await fetchOrderLineItems(supabase, inv.order_id, inv.vat_included)

      // Compose Oblio payload
      const payload = composeOblioInvoice(inv, lineItems)

      // POST to Oblio — de aici încolo o factură POATE exista la Oblio.
      postAttempted = true
      const oblio = await postOblioInvoice(payload, token, inv.test_mode)

      // Mark issued — supabase-js NU aruncă pe eroare, întoarce {error}. Dacă
      // înregistrarea eșuează (blip DB) DUPĂ un POST reușit, factura E creată la
      // Oblio dar rândul rămâne 'generating' → un retry ar produce DUPLICAT.
      // Ridicăm un throw marcat ca „emisă" ca să cadă pe ramura AMBIGUĂ (terminal).
      const { error: markErr } = await supabase.rpc('bridge_oblio_mark_issued', {
        p_invoice_id: inv.invoice_id,
        p_series:     oblio.seriesName || inv.default_series,
        p_number:     String(oblio.number || ''),
        p_link:       oblio.link || '',
        p_einvoice:   oblio.einvoice || null,
        p_token:      oblio.token || null,
      })
      if (markErr) {
        const e = new Error(
          `factură EMISĂ la Oblio (${oblio.seriesName}-${oblio.number}) dar înregistrarea a eșuat: ${markErr.message}`,
        )
        e.oblioIssued = true
        throw e
      }
      issued++

      console.log(`[oblio] Issued ${oblio.seriesName}-${oblio.number} for invoice ${inv.invoice_id}`)
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err)
      // Rezultat AMBIGUU: factura POATE fi deja creată la Oblio, iar un retry
      // automat ar produce un DUPLICAT fiscal. Se decide pe STRUCTURĂ, nu pe text:
      //   (a) factura a fost emisă dar înregistrarea a eșuat (err.oblioIssued), SAU
      //   (b) POST-ul a fost atins ȘI eroarea nu e un refuz dovedit al Oblio
      //       (OblioResponseError cu refused=true, vezi provesNotCreated). O eroare
      //       necunoscută cade deci pe partea sigură: verificare manuală.
      // Erorile DINAINTE de POST (postAttempted=false) nu sunt niciodată ambigue →
      // retry sigur.
      const refused = err instanceof OblioResponseError && err.refused === true
      const ambiguous = err?.oblioIssued === true || (postAttempted && !refused)
      const storedErr = ambiguous
        ? `POSIBIL DUPLICAT — verifică în Oblio (order:${inv.order_id}) înainte de retry. Cauză: ${errMsg}`
        : errMsg
      console.error(`[oblio] Failed for invoice ${inv.invoice_id}${ambiguous ? ' (AMBIGUU/posibil duplicat)' : ''}:`, errMsg)
      // AMBIGUU → mark_ambiguous (mig 218: status='failed', FĂRĂ requeue) ca cron-ul
      // să NU reia; founderul verifică în Oblio și retrimite MANUAL. Clar/pre-POST →
      // mark_failed (retry auto sigur).
      await supabase.rpc(ambiguous ? 'bridge_oblio_mark_ambiguous' : 'bridge_oblio_mark_failed', {
        p_invoice_id: inv.invoice_id,
        p_error:      storedErr.slice(0, 1000),
      })
      failed++

      // If auth failed, drop token cache (force re-auth next iteration)
      if (errMsg.includes('401') || errMsg.includes('Unauthorized')) {
        tokenCache.delete(`${inv.api_email}:${inv.test_mode}`)
      }
    }
  }

  // Status code reflectă rezultatul batch-ului, ca monitorizarea externă bazată
  // pe status code (nu doar pe body) să vadă problema:
  //   - eșec total (toate facturile din batch au eșuat) → 500
  //   - eșec parțial → 200, cu detaliile issued/failed în body
  //   - succes total → 200
  const allFailed = failed > 0 && failed === queued.length
  const statusCode = allFailed ? 500 : 200

  return {
    statusCode,
    body: JSON.stringify({ processed: queued.length, issued, failed }),
  }
}

// ── Oblio API: get access token ───────────────────────────────
// Întoarce { token, expiresAt } — expiresAt e un timestamp (ms epoch) calculat
// din data.expires_in, folosit de apelant pentru a re-autentifica proactiv
// înainte de expirare (vezi tokenCache în handler).
async function getOblioToken(apiEmail, apiSecret, testMode) {
  const base = testMode ? OBLIO_TEST_BASE : OBLIO_BASE

  const res = await fetchWithTimeout(`${base}/authorize/token`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Accept': 'application/json',
    },
    body: new URLSearchParams({
      client_id:     apiEmail,
      client_secret: apiSecret,
      grant_type:    'client_credentials',
    }).toString(),
  })

  if (!res.ok) {
    const text = await res.text()
    throw new Error(`Oblio auth ${res.status}: ${text.slice(0, 200)}`)
  }

  const data = await res.json()
  if (!data.access_token) {
    throw new Error(`Oblio auth response missing access_token: ${JSON.stringify(data).slice(0, 200)}`)
  }

  // expires_in e în secunde; scădem o marjă de siguranță de 30s ca să nu
  // trimitem un POST cu un token care expiră chiar în timpul cererii.
  const expiresInSec = Number(data.expires_in)
  const safetyMarginMs = 30_000
  const expiresAt = Number.isFinite(expiresInSec)
    ? Date.now() + expiresInSec * 1000 - safetyMarginMs
    : Date.now() + 5 * 60_000 - safetyMarginMs  // fallback conservator: 5 min dacă lipsește expires_in

  return { token: data.access_token, expiresAt }
}

// ── Fetch order line items from DB ───────────────────────────
async function fetchOrderLineItems(supabase, orderId, vatIncluded) {
  // #4: coloana corecta e unit_price_snapshot (nu unit_price, inexistent). item_total include
  // delta-urile de modificatori/extras → folosit pentru pretul real de linie (#6).
  // mig 272 (RES-20): cota TVA vine din SNAPSHOT-ul liniei (vat_rate_snapshot,
  // scris la vânzare), nu din products.vat_group + vat_rates la EMITERE — care
  // poate fi la zile distanță (retry manual, mig 218/239) și după o schimbare
  // de cotă / o reclasificare / o ștergere a produsului. Numele liniei urmează
  // aceeași regulă (product_name_snapshot, ca pe bonul FiscalNet).
  const { data: items, error } = await supabase
    .from('order_items')
    .select(
      'quantity, unit_price_snapshot, item_total, product_name_snapshot, vat_group_snapshot, vat_rate_snapshot, products(name, vat_group)',
    )
    .eq('order_id', orderId)

  if (error) throw new Error(`Order items fetch: ${error.message}`)

  if (!items || items.length === 0) {
    throw new Error(`Order ${orderId} has no items`)
  }

  // Get VAT rates for the restaurant + totalul REAL (post-discount) al comenzii.
  const { data: order } = await supabase
    .from('orders').select('restaurant_id, total, discount_amount').eq('id', orderId).single()

  const { data: vatRates } = await supabase
    .from('vat_rates')
    .select('vat_group, rate_percent')
    .eq('restaurant_id', order.restaurant_id)

  const vatMap = {}
  for (const v of (vatRates || [])) {
    vatMap[v.vat_group] = parseFloat(v.rate_percent)
  }

  // Normalizăm întâi liniile la GROSS/unitate (TVA inclus, ca order.total).
  const rows = items.map((it) => {
    const name = it.product_name_snapshot || it.products?.name || 'Produs'
    // Cota de la VÂNZARE (mig 272). Fallback pe cota CURENTĂ a grupei DOAR pentru
    // rânduri fără snapshot (istoric cu produs șters înainte de backfill).
    const snapRate = it.vat_rate_snapshot != null ? Number(it.vat_rate_snapshot) : null
    let vatPercent
    if (snapRate != null && Number.isFinite(snapRate)) {
      vatPercent = snapRate
    } else {
      const vatGroup = it.vat_group_snapshot ?? it.products?.vat_group ?? 1
      // Aliniat cu src/lib/vat.ts getVatRate: o grupă TVA lipsă din configurație e un
      // gap de configurare, NU 0%/19% implicit. Calculul silențios cu o cotă presupusă
      // ar produce subdeclarare/supradeclarare TVA pe bonul fiscal — eșuăm explicit,
      // handler-ul prinde eroarea și marchează factura `failed` cu mesaj clar.
      if (!Object.prototype.hasOwnProperty.call(vatMap, vatGroup)) {
        throw new Error(`Grupă TVA ${vatGroup} lipsă din configurație pentru produsul ${name}`)
      }
      vatPercent = vatMap[vatGroup]
    }
    // Factură fiscală: o cantitate zero/null/non-numerică e dată coruptă — eșuăm înainte de
    // a trimite la Oblio (altfel price s-ar calcula cu un fallback iar payload-ul ar trimite
    // cantitatea originală invalidă → total divergent).
    const qty = Number(it.quantity)
    if (!Number.isFinite(qty) || qty <= 0) {
      throw new Error(`Cantitate invalidă pe linia de comandă (produs: ${name})`)
    }
    // #6: prețul de linie = item_total/quantity (include modifier + extras deltas), nu doar
    // prețul de bază al produsului. item_total/unit_price_snapshot sunt GROSS (TVA inclus).
    const grossUnit =
      it.item_total != null
        ? parseFloat(it.item_total) / qty
        : parseFloat(it.unit_price_snapshot)
    return { name, qty, vatPercent, grossUnit }
  })

  // ── Discount la nivel de comandă (HIGH-1) ──────────────────────────────────
  // Liniile (item_total) sunt PRE-discount, dar order.total e POST-discount
  // (mig 031: total = subtotal − discount_amount) — și exact order.total e ce a
  // plătit clientul și ce s-a fiscalizat pe casă. Fără corecție, factura Oblio
  // supra-factura cu discount_amount (TVA supradeclarat + factură ≠ bon ≠ încasat).
  // Distribuim discount-ul PROPORȚIONAL scalând fiecare linie cu order.total/subtotal;
  // TVA per linie rămâne corect (proporțional redus), iar Σ linii = order.total.
  const subtotalGross = rows.reduce((s, r) => s + r.grossUnit * r.qty, 0)
  const orderTotal = order && order.total != null ? parseFloat(order.total) : NaN
  const discountAmount = order && order.discount_amount != null ? parseFloat(order.discount_amount) : 0
  const factor =
    discountAmount > 0 && subtotalGross > 0 && Number.isFinite(orderTotal)
      ? orderTotal / subtotalGross
      : 1

  // ── Rotunjire la BANI + restul pe linia CEA MAI MARE (BF-8) ─────────────────
  // Un factor zecimal infinit (3 × 10 lei, discount 10 → 0,9 e exact, dar 20/30 sau
  // 1/3 nu) dădea un preț unitar cu zecimale pe care Oblio îl rotunjește la 2: 6,67 × 3
  // = 20,01 ≠ 20,00 plătit. Lucrăm în bani întregi: totalul liniei se rotunjește o
  // dată, iar pe discount reziduul față de order.total (rotunjiri independente per
  // linie) se absoarbe pe linia cu suma CEA MAI MARE (la egalitate, ultima dintre
  // ele). NU pe ultima linie oarbă: o ultimă linie de 0 lei (garnitură gratuită) ar
  // fi primit −1 ban, adică un preț NEGATIV pe o factură fiscală. Dacă reziduul
  // negativ depășește linia cea mai mare (practic imposibil — reziduul e de ordinul
  // a câțiva bani), restul trece pe următoarea, fără să coboare vreo linie sub 0.
  // O linie cu cantitate > 1 al cărei preț unitar nu se împarte exact în bani se
  // desparte în (qty-1) × preț rotunjit + 1 × restul, deci Σ(preț × cantitate) ==
  // totalul liniei.
  const lineCents = rows.map((r) => Math.round(Number((r.grossUnit * r.qty * factor * 100).toFixed(6))))
  if (factor !== 1 && Number.isFinite(orderTotal) && lineCents.length > 0) {
    let residual = Math.round(orderTotal * 100) - lineCents.reduce((s, c) => s + c, 0)
    // indicii ordonați descrescător după sumă; la egalitate, indicele MAI MARE întâi
    const byAmount = lineCents.map((_, i) => i).sort((a, b) => lineCents[b] - lineCents[a] || b - a)
    for (const i of byAmount) {
      if (residual === 0) break
      const delta = residual > 0 ? residual : Math.max(residual, -lineCents[i])
      lineCents[i] += delta
      residual -= delta
    }
  }

  const out = []
  rows.forEach((r, i) => {
    const total = lineCents[i]
    const push = (qty, grossCentsPerUnit) => {
      const grossUnit = grossCentsPerUnit / 100
      // Oblio interpretează `price` în funcție de `vatIncluded`: gross (nu mai adaugă
      // TVA) sau net (adaugă TVA peste). Derivăm NET-ul când vatIncluded=false, ca
      // totalul facturii să rămână = gross-ul plătit (post-discount) în ambele cazuri.
      const price = vatIncluded ? grossUnit : grossUnit / (1 + r.vatPercent / 100)
      out.push({ name: r.name, quantity: qty, price, vatPercentage: r.vatPercent, vatIncluded })
    }
    if (Number.isInteger(r.qty) && r.qty > 1) {
      // floor, NU round (recenzie CodeRabbit pe #285): un unitar rotunjit în SUS
      // face ca `unit*(qty-1) > total` și rândul-rest să iasă NEGATIV (7 bani pe
      // 10 bucăți: round → 1, rest = 7 − 9 = −2). Cu floor restul e ≥ unit ≥ 0.
      const unit = Math.floor(total / r.qty)
      if (unit * r.qty === total) {
        push(r.qty, unit)
      } else {
        push(r.qty - 1, unit)
        push(1, total - unit * (r.qty - 1))
      }
    } else {
      push(r.qty, total / r.qty)
    }
  })
  return out
}

// ── Derivă denumirea cotei TVA (vatName) din procentul real ──
// Oblio cere un `vatName` care corespunde procentului; hardcodarea 'Normala' pentru
// orice cotă (9%/5%/0%) producea o etichetă TVA greșită pe factură (risc fiscal).
// Mapare pe cotele RO uzuale:
//   - 19/21 → 'Normala' (cota standard)
//   - 9/5/11 → 'Redusa' (cote reduse)
//   - 0 → 'SFDD' (scutit fără drept de deducere)
// ATENȚIE: aceste denumiri TREBUIE să existe ca și cote configurate în contul Oblio al
// clientului; dacă un client folosește alte denumiri, factura e respinsă de Oblio.
function vatNameFromPercent(pct) {
  const p = Number(pct)
  if (p === 0) return 'SFDD'
  if (p === 9 || p === 5 || p === 11) return 'Redusa'
  // 19/21 și orice altă cotă pozitivă necunoscută → cota standard 'Normala'.
  return 'Normala'
}

// ── Compose Oblio invoice payload ────────────────────────────
// Ziua calendaristica in fusul Romaniei, format YYYY-MM-DD.
// `toISOString()` da ziua in UTC: o plata la 00:30 EET e 22:30 UTC in ziua
// PRECEDENTA, deci ar muta livrarea cu o zi inapoi exact la comenzile de noapte
// — si peste granita de luna, in alta perioada fiscala. 'sv-SE' produce nativ
// formatul ISO scurt.
const RO_DAY_FMT = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Bucharest' })
function romaniaDay(value) {
  const d = value ? new Date(value) : new Date()
  if (Number.isNaN(d.getTime())) return null
  return RO_DAY_FMT.format(d)
}

/**
 * Referința bonului fiscal (mig 276 / RES-18). O factură emisă pentru o vânzare
 * deja BONATĂ trebuie să trimită la bon: numărul (NRBON, text) și ziua
 * tipăririi. Sursa e `pending_receipts` (status='success'), adusă de
 * `bridge_oblio_get_queued` în `receipt_bon_number` / `receipt_printed_at`
 * (= claimed_at al bonului, momentul tipăririi; completed_at doar ca rezervă).
 * Gol/blanc = fără bon. Ziua e cea ROMÂNEASCĂ (aceeași capcană de fus ca
 * deliveryDate: 21:30 UTC e 00:30 EEST în ziua următoare) și NU cade pe „azi"
 * când lipsește — o dată inventată pe o mențiune fiscală e mai rea decât lipsa
 * ei. Pe o DB fără mig 276 coloanele lipsesc → null → payload-ul de dinainte.
 * @param {object} inv rândul revendicat de bridge_oblio_get_queued
 * @returns {{number: string, day: string|null}|null} null când comanda nu are bon reușit
 */
function receiptRef(inv) {
  const number = inv && inv.receipt_bon_number != null ? String(inv.receipt_bon_number).trim() : ''
  if (!number) return null
  const day = inv.receipt_printed_at ? romaniaDay(inv.receipt_printed_at) : null
  return { number, day }
}

/**
 * YYYY-MM-DD → DD.MM.YYYY (formatul uzual pe documentele românești).
 * @param {string|null} day ziua în forma produsă de romaniaDay()
 * @returns {string|null} null pe orice altă formă
 */
function roDateFromDay(day) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day || '')
  return m ? `${m[3]}.${m[2]}.${m[1]}` : null
}

/**
 * Textul TIPĂRIT pe factură (câmpul `mentions` din Oblio) care o leagă de bon.
 * Fără dată când momentul tipăririi lipsește — niciodată „azi".
 * @param {{number: string, day: string|null}} receipt referința din receiptRef()
 * @returns {string}
 */
function receiptMention(receipt) {
  const when = receipt.day ? roDateFromDay(receipt.day) : null
  return `Factura emisă în baza bonului fiscal nr. ${receipt.number}${when ? ` din ${when}` : ''}`
}

function composeOblioInvoice(inv, lineItems) {
  const today = romaniaDay()
  // Data LIVRARII determina exigibilitatea TVA, deci se aseaza pe momentul
  // INCASARII, nu pe cel al emiterii facturii. Conteaza cand cele doua se
  // despart: cron peste miezul noptii (si peste granita de luna), retry cu
  // backoff, sau retrimitere MANUALA de catre fondator dupa verificare in Oblio
  // (mig 218/239) — care poate fi la zile distanta. `issueDate` ramane azi
  // (chiar e ziua emiterii) si `dueDate` la fel: o scadenta anterioara datei de
  // emitere poate fi respinsa de Oblio.
  const deliveryDate = romaniaDay(inv.order_paid_at) || today
  const receipt = receiptRef(inv)

  const payload = {
    cif:       inv.company_cif,
    client: {
      cif:       inv.customer_cif || '0',
      name:      inv.customer_name,
      rc:        '',
      address:   inv.customer_address || '',
      state:     '',
      city:      '',
      country:   'Romania',
      iban:      '',
      bank:      '',
      email:     inv.customer_email || '',
      phone:     inv.customer_phone || '',
      contact:   '',
      vatPayer:  inv.is_b2b,
    },
    issueDate:    today,
    dueDate:      today,
    deliveryDate: deliveryDate,
    seriesName:   inv.default_series,
    language:     'RO',
    precision:    2,
    currency:     'RON',
    products: lineItems.map((li) => ({
      name:           li.name,
      code:           '',
      description:    '',
      price:          li.price,
      measuringUnit:  'buc',
      currency:       'RON',
      vatName:        vatNameFromPercent(li.vatPercentage),
      vatPercentage:  li.vatPercentage,
      vatIncluded:    li.vatIncluded,
      quantity:       li.quantity,
      productType:    'Marfa',
    })),
    issuerName:   '',
    issuerId:     '',
    noticeNumber: '',
    // Trasabilitate/dedup pe partea Oblio: legăm factura de order_id-ul intern.
    // LIMITARE: Oblio API nu expune (după research curent) un endpoint de căutare
    // după internalNote/idempotency key înainte de creare — deci acest câmp NU
    // previne activ un duplicat dacă primul POST a reușit la Oblio dar răspunsul
    // s-a pierdut înainte de mark_issued (retry va crea totuși un doc nou).
    // E doar trasabilitate manuală (căutare/reconciliere ulterioară în Oblio după
    // internalNote). Dedup real ar necesita un research suplimentar pe API-ul
    // Oblio (ex. verificare existență document pe seriesName+client înainte de POST).
    internalNote: receipt ? `order:${inv.order_id}; bon:${receipt.number}` : `order:${inv.order_id}`,
    deputyName:   '',
    deputyIdentityCard: '',
    deputyAuto:   '',
    selesAgent:   '',
    // Mențiune TIPĂRITĂ pe factură (mig 276): legătura cu bonul fiscal aferent.
    mentions:     receipt ? receiptMention(receipt) : '',
    workStation:  'Sediu',
    useStock:     0,
    sendEmail:    inv.send_email ? 1 : 0,
  }

  return payload
}

// ── POST invoice to Oblio ────────────────────────────────────
async function postOblioInvoice(payload, token, testMode) {
  const base = testMode ? OBLIO_TEST_BASE : OBLIO_BASE

  const res = await fetchWithTimeout(`${base}/docs/invoice`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${token}`,
      'Content-Type': 'application/json',
      'Accept': 'application/json',
    },
    body: JSON.stringify(payload),
  })

  const text = await res.text()
  let data
  try { data = JSON.parse(text) } catch { data = { raw: text } }

  // Succesul Oblio se confirmă POZITIV, nu prin absența substringului „error"
  // (care marca greșit mesaje gen „No errors"). Cerem: HTTP ok + status 200 (dacă
  // e prezent) + un NUMĂR de factură real în data.data — altfel un răspuns ambiguu
  // putea fi marcat `issued` cu number gol.
  const httpOk = res.ok && (data?.status == null || Number(data.status) === 200)
  const invoiceNumber = data?.data?.number
  const hasNumber = invoiceNumber != null && String(invoiceNumber).trim().length > 0
  if (!httpOk || !hasNumber) {
    throw new OblioResponseError(
      `Oblio invoice ${res.status}: ${data?.statusMessage || text.slice(0, 200)}`,
      { httpStatus: res.status, refused: provesNotCreated(res, data, hasNumber) },
    )
  }

  // Successful response: { status: 200, statusMessage: 'Success', data: { seriesName, number, link, ... } }
  return data.data
}

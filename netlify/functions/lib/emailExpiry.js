// netlify/functions/lib/emailExpiry.js
// Emailuri care nu mai au sens la momentul trimiterii (perechea lui
// `expiryReason` din process-sms-queue.js).
//
// De ce există: coada se umple și cât timp worker-ul nu rulează (triggerele din
// DB și pg_cron scriu în ea indiferent de planificator). Când cron-ul revine
// după săptămâni sau luni, claim_email_batch ia TOATE rândurile scadente, deci
// patronul ar primi „Rezervare nouă" pentru o seară de acum trei luni, „Ieri:
// 1.240 lei" pentru o zi din vară și „Trial-ul se termină în 3 zile" după ce
// s-a terminat. Asemenea emailuri nu sunt doar inutile, dezinformează.
//
// Regula de alegere: intră în tabelă DOAR un email a cărui frază principală e o
// afirmație despre ACUM („ieri", „în 3 zile", „tocmai", „acum N zile", o oră de
// rezervare) și care devine falsă sau e înlocuită de un email mai nou. Limita e
// momentul de la care emailul poate doar să încurce; la îndoială, mai mare.
// Banii, deconturile, confirmările și alertele către fondator nu expiră
// niciodată. Un tip nou în TEMPLATES trebuie așezat explicit într-una dintre
// cele două tabele (AG1 din tests/functions/email-age-guard.test.js).
//
// Vârsta se măsoară de la `scheduled_for`, ca sonda de coadă din /health (mig
// 271), nu de la `created_at`: un email programat pentru mai târziu nu e vechi,
// iar `admin_retry_email` (butonul fondatorului) mută `scheduled_for` pe acum,
// deci o retrimitere cerută de om pleacă. EXCEPȚIE: tipurile cu `momentKey`. O
// rezervare trecută sau un trial încheiat nu redevin adevărate la retrimitere,
// deci rândul se închide și atunci, cu motiv (AG5).
'use strict'

const HOUR_MS = 60 * 60_000
const DAY_MS = 24 * HOUR_MS

// Două feluri de limită:
//   momentKey  cheia din template_data cu momentul despre care vorbește emailul;
//              cât timp e în viitor (plus graceMs), vârsta în coadă nu contează;
//   maxAgeMs   vârsta maximă; pentru tipurile cu momentKey e doar rezerva, când
//              momentul lipsește sau nu se poate citi.
// Fără moment citibil și fără maxAgeMs, emailul NU expiră (spre trimitere).
const EMAIL_EXPIRY = Object.freeze({
  // Oaspetele: „Te așteptăm" după ora rezervării e greșit din prima secundă
  // (aceeași regulă ca SMS-ul de reminder).
  reservation_reminder: { momentKey: 'starts_at', reason: 'ora rezervării a trecut' },

  // Localul: două ore de grație după oră. O rezervare făcută pe loc
  // (min_advance_hours poate fi 0) are ora ÎNAINTEA următorului tick al cozii,
  // iar localul trebuie s-o afle. Durata implicită a unei rezervări e de 90 de
  // minute (mig 057), deci după două ore masa s-a eliberat oricum.
  reservation_created: { momentKey: 'starts_at', graceMs: 2 * HOUR_MS, reason: 'ora rezervării a trecut' },
  // „Masa s-a eliberat — o poți oferi mai departe": aceeași fereastră.
  reservation_cancelled: { momentKey: 'starts_at', graceMs: 2 * HOUR_MS, reason: 'ora rezervării a trecut' },

  // Stripe trimite trial_will_end cu 3 zile înainte, iar webhook-ul pune
  // `ends_at` (secunde Unix). Cât timp trialul curge, avertismentul e util chiar
  // întârziat. Fără `ends_at`: 3 zile, adică exact cât anunță textul.
  trial_ending_3d: { momentKey: 'ends_at', maxAgeMs: 3 * DAY_MS, reason: 'perioada de probă s-a încheiat' },
  // „se termină mâine": o zi, din același motiv (fără producător azi).
  trial_ending_1d: { momentKey: 'ends_at', maxAgeMs: DAY_MS, reason: 'perioada de probă s-a încheiat' },

  // „Vom reîncerca automat în 3 zile": după o săptămână Stripe a reîncercat deja,
  // iar fiecare încercare are emailul ei (dedup pe factură + încercare, mig 220).
  payment_failed: { maxAgeMs: 7 * DAY_MS, reason: 'plata a fost reîncercată între timp' },
  // „contul rămâne activ fără întreruperi": adevărat pentru ciclul plătit. După
  // o lună s-a emis altă factură, care decide starea contului.
  payment_recovered: { maxAgeMs: 30 * DAY_MS, reason: 'ciclul de facturare s-a încheiat' },

  // „Ieri {venit}": a doua zi la 08:00 vine raportul următor.
  daily_report: { maxAgeMs: DAY_MS, reason: 'a apărut raportul zilei următoare' },
  // Raportul săptămânal: vinerea următoare vine altul.
  weekly_report: { maxAgeMs: 7 * DAY_MS, reason: 'a apărut raportul săptămânii următoare' },
  // „Raportul de luni" al fondatorului: la fel (fără producător azi).
  founder_weekly_digest: { maxAgeMs: 7 * DAY_MS, reason: 'a apărut raportul săptămânii următoare' },

  // „ultima comandă a fost acum N zile": după o săptămână numărul e greșit, iar
  // localul poate avea din nou comenzi. Cheia de dedup e LUNARĂ (mig 061): dacă
  // pauza continuă, detectorul pune luna următoare un email cu numărul corect.
  win_back_7d: { maxAgeMs: 7 * DAY_MS, reason: 'numărul de zile fără comenzi nu mai e corect' },
  win_back_30d: { maxAgeMs: 7 * DAY_MS, reason: 'numărul de zile fără comenzi nu mai e corect' },
  // Scorul se recalculează la 30 de minute, iar agentul e rugat să sune „în
  // zilele următoare". Alerta are dedup zilnic (mig 300), deci una nouă poate veni.
  agent_client_at_risk: { maxAgeMs: 7 * DAY_MS, reason: 'scorul de sănătate nu mai e actual' },

  // „Acum ai acces complet…" / „tocmai s-a procesat prima comandă" / „Tocmai ai
  // depășit 100 comenzi": după o lună (primul ciclu de abonament) nu mai e
  // „acum", iar un bun-venit către un client vechi arată ca o defecțiune.
  welcome: { maxAgeMs: 30 * DAY_MS, reason: 'evenimentul are peste o lună' },
  milestone_first_month: { maxAgeMs: 30 * DAY_MS, reason: 'evenimentul are peste o lună' },
  milestone_100_orders: { maxAgeMs: 30 * DAY_MS, reason: 'evenimentul are peste o lună' },
})

// Tipurile care pleacă ORICÂT de vechi ar fi, cu motiv obligatoriu.
const EMAIL_NEVER_EXPIRES = Object.freeze({
  subscription_cancelled: 'confirmarea că nu mai e taxat rămâne adevărată și îi e datorată clientului',
  invoice_ready: 'factura rămâne disponibilă; e un document contabil',
  affiliate_payout_statement: 'decont: suma și factura cerută rămân valabile până la plată',
  affiliate_payout_sent: 'confirmarea unui transfer de bani făcut',
  affiliate_payout_blocked: 'plata rămâne blocată până acționează afiliatul',
  affiliate_new_client: 'atribuirea e o stare durabilă, vizibilă și în panou',
  partner_access_requested: 'cererea de acces rămâne deschisă până răspunde patronul',
  founder_alert: 'risc de bani sau juridic: fondatorul trebuie să afle, oricât de târziu',
  milestone_1000_orders: 'conține o promisiune (diploma prin poștă) care se onorează',
  nps_survey: 'întrebarea e valabilă oricând, iar detectorul nu o mai pune a doua oară (mig 061)',
  custom: 'scris de fondator; doar el știe cât e valabil',
  onboarding_no_products: 'fără producător; limita se decide odată cu producătorul',
  onboarding_no_orders: 'fără producător; limita se decide odată cu producătorul',
  monthly_recap: 'fără producător; limita se decide odată cu producătorul',
  health_score_alert: 'fără producător din mig 300 (rândurile vechi au fost anulate acolo)',
})

/** Număr = secunde Unix (Stripe); șir = ISO 8601. Orice altceva → NaN. */
function momentMs(v) {
  if (typeof v === 'number') return v * 1000
  return typeof v === 'string' && v ? new Date(v).getTime() : NaN
}

/**
 * Motivul pentru care emailul nu mai are sens la `nowMs`, sau null (se trimite).
 * Orice dată lipsă ori de necitit înseamnă null.
 */
function emailExpiryReason(email, nowMs) {
  const kind = email.template_kind
  if (!Object.prototype.hasOwnProperty.call(EMAIL_EXPIRY, kind)) return null
  const rule = EMAIL_EXPIRY[kind]

  if (rule.momentKey) {
    const moment = momentMs((email.template_data || {})[rule.momentKey])
    if (Number.isFinite(moment)) return nowMs > moment + (rule.graceMs || 0) ? rule.reason : null
  }

  if (!rule.maxAgeMs) return null
  const due = new Date(email.scheduled_for || email.created_at).getTime()
  if (!Number.isFinite(due) || nowMs - due <= rule.maxAgeMs) return null
  return `${rule.reason} (în coadă de peste ${rule.maxAgeMs / DAY_MS} ${rule.maxAgeMs === DAY_MS ? 'zi' : 'zile'})`
}

module.exports = { EMAIL_EXPIRY, EMAIL_NEVER_EXPIRES, emailExpiryReason }

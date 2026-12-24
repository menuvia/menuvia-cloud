// cloudflare/lib/registry.cjs — GENERAT, nu se editează de mână.
// Regenerare: node cloudflare/scripts/gen-registry.mjs
//
// Încărcările sunt LENEȘE deliberat: pornirea Worker-ului nu evaluează nicio
// funcție (platforma dă 1 s la pornire), citirile de mediu de la nivelul
// modulului se fac în timpul unei cereri, iar o dependență care nu se încarcă
// strică o singură funcție, nu tot Worker-ul.
'use strict'

module.exports = new Map([
  ['ai-config', () => require('../../netlify/functions/ai-config.js')],
  ['ai-credits-checkout', () => require('../../netlify/functions/ai-credits-checkout.js')],
  ['ai-generate-image', () => require('../../netlify/functions/ai-generate-image.js')],
  ['ai-proxy', () => require('../../netlify/functions/ai-proxy.js')],
  ['automation-cron', () => require('../../netlify/functions/automation-cron.js')],
  ['codvia-order', () => require('../../netlify/functions/codvia-order.js')],
  ['health', () => require('../../netlify/functions/health.js')],
  ['oblio-generator', () => require('../../netlify/functions/oblio-generator.js')],
  ['process-email-queue', () => require('../../netlify/functions/process-email-queue.js')],
  ['process-sms-queue', () => require('../../netlify/functions/process-sms-queue.js')],
  ['recrutare-contact', () => require('../../netlify/functions/recrutare-contact.js')],
  ['send-health-slack-alerts', () => require('../../netlify/functions/send-health-slack-alerts.js')],
  ['send-invite', () => require('../../netlify/functions/send-invite.js')],
  ['send-push', () => require('../../netlify/functions/send-push.js')],
  ['send-reservation-reminders', () => require('../../netlify/functions/send-reservation-reminders.js')],
  ['sitemap', () => require('../../netlify/functions/sitemap.js')],
  ['stripe-checkout', () => require('../../netlify/functions/stripe-checkout.js')],
  ['stripe-connect', () => require('../../netlify/functions/stripe-connect.js')],
  ['stripe-connect-webhook', () => require('../../netlify/functions/stripe-connect-webhook.js')],
  ['stripe-portal', () => require('../../netlify/functions/stripe-portal.js')],
  ['stripe-webhook', () => require('../../netlify/functions/stripe-webhook.js')],
  ['table-payment', () => require('../../netlify/functions/table-payment.js')],
  ['welcome-email', () => require('../../netlify/functions/welcome-email.js')],
])

// cloudflare/probe/checks.cjs — verificările care se execută ÎN workerd.
// Rulează în Worker-ul de probă; rezultatele se judecă în run.mjs, pe Node.
'use strict'

const crypto = require('crypto')
const dns = require('dns').promises
const { intlCanary } = require('../../netlify/functions/lib/intlCanary.js')
const { intlSamples } = require('./intl-samples.cjs')

/** `process.env` populat de platformă, fără ajutorul dispecerului. */
function env(_input, { envAtStartup }) {
  return { atStartup: envAtStartup, inRequest: typeof process.env.STRIPE_SECRET_KEY }
}

/** Încarcă o funcție din registru, cu toate dependențele ei. */
function load({ name }, { registry }) {
  return { handler: typeof registry.get(name)().handler }
}

/** Decriptarea din ai-proxy.js (`decrypt`), pe un text cifrat de Node. */
function aes({ payload, secret }) {
  const [, iv, tag, data] = payload.split(':')
  const key = crypto.createHash('sha256').update(secret).digest()
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'))
  decipher.setAuthTag(Buffer.from(tag, 'base64'))
  return Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8')
}

/** Exact apelul din garda SSRF (ai-proxy.js și ai-config.js). */
async function lookup({ host }) {
  return dns.lookup(host, { all: true })
}

function intl() {
  return { canary: intlCanary(), samples: intlSamples() }
}

/**
 * Construiește o notificare web-push fără s-o trimită: JWT-ul VAPID semnat și
 * corpul criptat. Aceiași parametri ca send-push.js (setVapidDetails + trimitere).
 */
function webpush({ subscription, payload, publicKey, privateKey }) {
  const lib = require('web-push')
  lib.setVapidDetails('mailto:probe@example.com', publicKey, privateKey)
  const details = lib.generateRequestDetails(subscription, payload)
  return { ...details, body: Buffer.from(details.body).toString('base64') }
}

/**
 * Un apel Stripe spre serverul fals: pe Workers SDK-ul folosește `fetch`, nu
 * `https.request` pe care îl verifică tests/stripe-contract. Contează antetele:
 * versiunea fixată și contul conectat.
 */
async function stripeOutbound({ port }) {
  const Stripe = require('stripe')
  const stripe = new Stripe(process.env.STRIPE_SECRET_KEY, {
    apiVersion: '2023-10-16',
    timeout: 6000,
    maxNetworkRetries: 0,
    host: '127.0.0.1',
    port,
    protocol: 'http',
  })
  return stripe.paymentIntents.cancel('pi_probe', undefined, { stripeAccount: 'acct_probe' })
}

module.exports = { env, load, aes, lookup, intl, webpush, stripeOutbound }

// cloudflare/lib/adapter.cjs
// Traducerea dintre `Request`/`Response` (Workers) și forma Lambda pe care o
// așteaptă funcțiile din netlify/functions/ — aceleași fișiere, NESCHIMBATE, pe
// care le rulează Netlify și shim-ul de VPS.
//
// Referința e deploy/server.js: testul diferențial (WA13) trimite aceleași cereri
// la ambele. Diferențele DELIBERATE, toate mai stricte:
//   - plafonul de corp e 6 MB (limita reală a unei funcții Netlify), verificat pe
//     flux: un corp fără Content-Length nu ajunge întreg în memoria izolatului,
//     care e partajată de cererile simultane. Peste plafon → 413;
//   - adresa clientului vine DOAR din `cf-connecting-ip`, pus de platformă.
//     `x-nf-client-connection-ip` și `x-forwarded-for` trimise de client se
//     suprascriu (sau se șterg): sunt cheia limitelor pe IP;
//   - `host` se ia din adresa cererii, cu litere mici;
//   - răspunsurile primesc `nosniff` și, dacă funcția n-a spus altceva, `no-store`
//     (fișierul `_headers` se aplică doar pe assets, nu pe răspunsurile Worker-ului).
//
// Pur: doar API-uri Web + Buffer, deci rulează la fel sub Node 22 și sub workerd.
'use strict'

const MAX_BODY_BYTES = 6 * 1024 * 1024
// Statusurile pentru care `Response` refuză un corp (chiar și șirul gol).
const NULL_BODY_STATUS = new Set([204, 205, 304])

class BodyTooLargeError extends Error {}
class InvocationTimeoutError extends Error {}

/**
 * Corpul cererii ca text, sau `null` când lipsește.
 *
 * Textul se obține cu `ignoreBOM: true`, NU cu `request.text()`: acela înghite
 * BOM-ul de la început, iar Stripe semnează octeții exacți — un corp „curățat"
 * ar pica verificarea semnăturii. Echivalent cu `Buffer.toString('utf8')` (WA2).
 *
 * @param {Request} request
 * @param {number} maxBytes
 * @returns {Promise<string|null>}
 */
async function readBody(request, maxBytes = MAX_BODY_BYTES) {
  if (!request.body) return null
  // Content-Length e doar o scurtătură: îl scrie clientul, deci nu ține loc de
  // numărătoare. Un antet lipsă sau mincinos cade pe plafonul de mai jos.
  if (Number(request.headers.get('content-length')) > maxBytes) {
    await request.body.cancel().catch(() => {})
    throw new BodyTooLargeError()
  }
  const reader = request.body.getReader()
  const chunks = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > maxBytes) {
      await reader.cancel().catch(() => {})
      throw new BodyTooLargeError()
    }
    chunks.push(value)
  }
  if (size === 0) return null
  return new TextDecoder('utf-8', { ignoreBOM: true }).decode(Buffer.concat(chunks, size))
}

/** Antetele cererii (chei cu litere mici), cu adresa clientului de la platformă. */
function eventHeaders(request, url) {
  const headers = {}
  for (const [name, value] of request.headers) headers[name] = value
  headers.host = url.host.toLowerCase()
  delete headers['x-nf-client-connection-ip']
  delete headers['x-forwarded-for']
  const ip = headers['cf-connecting-ip']
  if (ip) {
    headers['x-nf-client-connection-ip'] = ip
    headers['x-forwarded-for'] = ip
  }
  return headers
}

/** Evenimentul în forma Lambda (aceleași chei ca deploy/server.js). */
async function toEvent(request, url, maxBytes) {
  const queryStringParameters = {}
  for (const [key, value] of url.searchParams) queryStringParameters[key] = value
  return {
    httpMethod: request.method,
    path: url.pathname,
    headers: eventHeaders(request, url),
    queryStringParameters,
    body: await readBody(request, maxBytes),
    isBase64Encoded: false,
  }
}

function harden(headers) {
  if (!headers.has('X-Content-Type-Options')) headers.set('X-Content-Type-Options', 'nosniff')
  if (!headers.has('Cache-Control')) headers.set('Cache-Control', 'no-store')
  return headers
}

/** Răspunsul unei funcții (`{ statusCode, headers, body, isBase64Encoded }`) → `Response`. */
function toResponse(result) {
  const out = result || {}
  const headers = new Headers()
  for (const [name, value] of Object.entries(out.headers || {})) {
    if (value === undefined || value === null) continue
    if (Array.isArray(value)) for (const item of value) headers.append(name, String(item))
    else headers.set(name, String(value))
  }
  if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/json')
  harden(headers)
  const status = Number(out.statusCode) || 200
  let body = null
  if (!NULL_BODY_STATUS.has(status)) {
    body = out.isBase64Encoded ? Buffer.from(out.body || '', 'base64') : out.body || ''
  }
  return new Response(body, { status, headers })
}

function jsonResponse(status, payload) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: harden(new Headers({ 'Content-Type': 'application/json' })),
  })
}

/** 404 cu text simplu, niciodată păstrat în cache. */
function notFound(text) {
  return new Response(text, {
    status: 404,
    headers: harden(new Headers({ 'Content-Type': 'text/plain; charset=utf-8' })),
  })
}

/**
 * Răspunsul pentru un nume necunoscut. Același și pentru o funcție doar de cron
 * chemată din afară: un 403 ar confirma că funcția există.
 */
function unknownFunction(name) {
  return notFound(`Funcție necunoscută: ${name}`)
}

/**
 * Cursă între lucru și un plafon de timp. Codul funcției nu se poate opri din
 * afară; plafonul eliberează cererea (sau tick-ul de cron) și face blocajul vizibil.
 */
async function withTimeout(work, ms) {
  let timer
  const gate = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new InvocationTimeoutError(`invocare peste ${ms} ms`)), ms)
  })
  try {
    return await Promise.race([work, gate])
  } finally {
    clearTimeout(timer)
  }
}

module.exports = {
  MAX_BODY_BYTES,
  BodyTooLargeError,
  InvocationTimeoutError,
  readBody,
  toEvent,
  toResponse,
  jsonResponse,
  notFound,
  unknownFunction,
  withTimeout,
}

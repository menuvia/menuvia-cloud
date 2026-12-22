// src/lib/fn.ts
// URL-ul unei funcții serverless, centralizat + portabil între hosturi.
//
// Default = same-origin `/.netlify/functions/<name>`: aceeași cale pe toate cele
// trei gazde care știu să ruleze funcțiile (Netlify, shim-ul de VPS din deploy/ și
// Worker-ul din cloudflare/), deci mutarea aplicației nu schimbă nimic aici.
// `VITE_FUNCTIONS_BASE` rămâne o portiță pentru funcții servite de pe altă adresă;
// nicio gazdă nu o setează azi.
const RAW_BASE = import.meta.env.VITE_FUNCTIONS_BASE
const FUNCTIONS_BASE = (
  typeof RAW_BASE === 'string' && RAW_BASE.trim() ? RAW_BASE.trim() : '/.netlify/functions'
).replace(/\/+$/, '')

/** Construiește URL-ul unei funcții serverless după numele ei (fără extensie). */
export function fnUrl(name: string): string {
  return `${FUNCTIONS_BASE}/${name}`
}

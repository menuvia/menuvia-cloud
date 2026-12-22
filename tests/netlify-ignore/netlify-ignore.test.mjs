// tests/netlify-ignore/netlify-ignore.test.mjs
// NI1–NI18: comanda `ignore` din netlify.toml (scripts/netlify-ignore.sh), pe un
// repo git de TEST construit aici (fără rețea). Contractul Netlify e inversat:
// exit 0 = build ANULAT, exit 1 = build RULEAZĂ — o greșeală poate opri
// producția, deci fiecare caz incert trebuie să ducă la BUILD. Producția se
// publică la CERERE (NI12–NI18), deci regula „ce fișiere intră în build” se
// verifică pe un branch deploy (NI4–NI6, NI9, NI11): acolo decide ea.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync, execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const SCRIPT = join(ROOT, 'scripts', 'netlify-ignore.sh')
let repo
const g = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8' }).trim()
function commit(files, msg = 'c') {
  for (const [p, c] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, p)), { recursive: true })
    writeFileSync(join(repo, p), c)
  }
  g('add', '-A')
  g('commit', '-q', '-m', msg)
  return g('rev-parse', 'HEAD')
}
function run(env) {
  const r = spawnSync('bash', [SCRIPT], { cwd: repo, encoding: 'utf8', env: { PATH: process.env.PATH, ...env } })
  return { code: r.status, out: r.stdout + r.stderr }
}
const BUILD = 1
const SKIP = 0

before(() => {
  repo = mkdtempSync(join(tmpdir(), 'ni-'))
  g('init', '-q')
  g('config', 'user.email', 't@t')
  g('config', 'user.name', 't')
  commit({ 'src/a.ts': '1', 'docs/x.md': '1', 'README.md': '1' }, 'base')
})
after(() => rmSync(repo, { recursive: true, force: true }))

test('NI1: deploy-preview → SKIP mereu, chiar cu cod schimbat', () => {
  const base = g('rev-parse', 'HEAD')
  const head = commit({ 'src/a.ts': '2' })
  assert.equal(run({ CONTEXT: 'deploy-preview', CACHED_COMMIT_REF: base, COMMIT_REF: head }).code, SKIP)
})
test('NI2: branch deploy cu cod schimbat → BUILD', () => {
  const base = g('rev-parse', 'HEAD~1')
  const head = g('rev-parse', 'HEAD')
  assert.equal(run({ CONTEXT: 'branch-deploy', CACHED_COMMIT_REF: base, COMMIT_REF: head }).code, BUILD)
})
test('NI3: doar docs/tests/.github/supabase/*.md din rădăcină → SKIP pe producție și pe branch deploy', () => {
  const base = g('rev-parse', 'HEAD')
  const head = commit({ 'docs/y.md': '2', 'tests/sql/a.sql': '1', '.github/workflows/w.yml': '1', 'supabase/migrations/1.sql': '1', 'CLAUDE.md': '1', 'bridge/x.js': '1', 'scripts/x.mjs': '1' })
  for (const CONTEXT of ['production', 'branch-deploy']) {
    const r = run({ CONTEXT, CACHED_COMMIT_REF: base, COMMIT_REF: head })
    assert.equal(r.code, SKIP, `${CONTEXT}: ${r.out}`)
  }
})
test('NI4: menuvia-pack/ INTRĂ în build (LegalPage îl importă) → BUILD', () => {
  const base = g('rev-parse', 'HEAD')
  const head = commit({ 'menuvia-pack/02-DRAFT-TERMENI.md': 'x' })
  assert.equal(run({ CONTEXT: 'branch-deploy', CACHED_COMMIT_REF: base, COMMIT_REF: head }).code, BUILD)
})
test('NI5: netlify.toml / funcții / package.json → BUILD', () => {
  for (const f of ['netlify.toml', 'netlify/functions/health.js', 'package.json', 'index.html', 'public/x.png']) {
    const base = g('rev-parse', 'HEAD')
    const head = commit({ [f]: String(Math.random()) })
    assert.equal(run({ CONTEXT: 'branch-deploy', CACHED_COMMIT_REF: base, COMMIT_REF: head }).code, BUILD, f)
  }
})
test('NI6: un singur fișier relevant printre multe irelevante → BUILD', () => {
  const base = g('rev-parse', 'HEAD')
  const head = commit({ 'docs/z.md': String(Math.random()), 'src/b.ts': String(Math.random()) })
  assert.equal(run({ CONTEXT: 'branch-deploy', CACHED_COMMIT_REF: base, COMMIT_REF: head }).code, BUILD)
})
test('NI7: fără bază / bază necunoscută / aceeași bază (redeploy manual) → BUILD', () => {
  const head = g('rev-parse', 'HEAD')
  assert.equal(run({ CONTEXT: 'production', COMMIT_REF: head }).code, BUILD)
  assert.equal(run({ CONTEXT: 'production', CACHED_COMMIT_REF: 'f'.repeat(40), COMMIT_REF: head }).code, BUILD)
  assert.equal(run({ CONTEXT: 'production', CACHED_COMMIT_REF: head, COMMIT_REF: head }).code, BUILD)
})
test('NI8: [skip ignore] în mesaj → BUILD chiar dacă s-au schimbat doar docs', () => {
  const base = g('rev-parse', 'HEAD')
  const head = commit({ 'docs/w.md': String(Math.random()) }, 'docs [skip ignore]')
  assert.equal(run({ CONTEXT: 'production', CACHED_COMMIT_REF: base, COMMIT_REF: head }).code, BUILD)
})
test('NI9: subdirector cu nume asemănător (docs-site/, testsuite/) NU e ignorat', () => {
  const base = g('rev-parse', 'HEAD')
  const head = commit({ 'docs-site/a.md': String(Math.random()), 'testsuite/a.ts': '1' })
  assert.equal(run({ CONTEXT: 'branch-deploy', CACHED_COMMIT_REF: base, COMMIT_REF: head }).code, BUILD)
})
test('NI11: mutarea unui fișier din src/ în docs/ (rename) → BUILD, nu SKIP', () => {
  // Fără --no-renames, `git diff --name-only` listează doar calea NOUĂ (docs/…),
  // iar un fișier-sursă șters ar trece drept „doar documentație”.
  const body = 'export const moved = 1\n'.repeat(5)
  commit({ 'src/moved.ts': body })
  const base = g('rev-parse', 'HEAD')
  g('mv', 'src/moved.ts', 'docs/moved.ts')
  g('commit', '-q', '-m', 'mută src → docs')
  const head = g('rev-parse', 'HEAD')
  assert.equal(run({ CONTEXT: 'branch-deploy', CACHED_COMMIT_REF: base, COMMIT_REF: head }).code, BUILD)
})
test('NI10: netlify.toml folosește scriptul ca `ignore` în [build]', () => {
  const toml = readFileSync(join(ROOT, 'netlify.toml'), 'utf8')
  const buildBlock = toml.split(/^\[/m).find((b) => b.startsWith('build]'))
  assert.match(buildBlock, /^\s*ignore\s*=\s*"bash scripts\/netlify-ignore\.sh"\s*$/m)
})
test('NI12: producție cu cod schimbat, fără cerere → SKIP, iar logul spune cum se publică', () => {
  const base = g('rev-parse', 'HEAD')
  const head = commit({ 'src/p.ts': String(Math.random()) }, 'Meniu: ceva nou (#1)')
  const r = run({ CONTEXT: 'production', CACHED_COMMIT_REF: base, COMMIT_REF: head })
  assert.equal(r.code, SKIP, r.out)
  assert.match(r.out, /\[deploy\]/)
})
test('NI13: [deploy] în TITLU → BUILD pe producție, cu tot ce s-a strâns de la ultima publicare', () => {
  const base = g('rev-parse', 'HEAD')
  commit({ 'src/p1.ts': '1' }, 'unu')
  const head = commit({ 'docs/p2.md': '1' }, 'doi [deploy]')
  assert.equal(run({ CONTEXT: 'production', CACHED_COMMIT_REF: base, COMMIT_REF: head }).code, BUILD)
})
test('NI14: [deploy] doar în CORP → SKIP (descrierea unui PR poate pomeni marcajul)', () => {
  // Și fără rând gol după titlu: `git log --format=%s` ar lipi rândul doi de titlu.
  for (const msg of ['titlu\n\nPublicarea se cere cu [deploy].', 'titlu\nPublicarea se cere cu [deploy].']) {
    const base = g('rev-parse', 'HEAD')
    const head = commit({ 'src/p3.ts': String(Math.random()) }, msg)
    assert.equal(run({ CONTEXT: 'production', CACHED_COMMIT_REF: base, COMMIT_REF: head }).code, SKIP, msg)
  }
})
test('NI15: build hook (INCOMING_HOOK_TITLE) → BUILD; pe deploy-preview tot SKIP', () => {
  const base = g('rev-parse', 'HEAD~1')
  const head = g('rev-parse', 'HEAD')
  const env = { CACHED_COMMIT_REF: base, COMMIT_REF: head, INCOMING_HOOK_TITLE: 'publica' }
  assert.equal(run({ ...env, CONTEXT: 'production' }).code, BUILD)
  assert.equal(run({ ...env, CONTEXT: 'deploy-preview' }).code, SKIP)
})
test('NI16: cererea nu se moștenește: commit-ul de după [deploy] nu mai publică singur', () => {
  const published = commit({ 'src/p4.ts': '1' }, 'publică [deploy]')
  const head = commit({ 'src/p5.ts': '1' }, 'următorul merge')
  assert.equal(run({ CONTEXT: 'production', CACHED_COMMIT_REF: published, COMMIT_REF: head }).code, SKIP)
})
test('NI17: cererea de publicare privește doar producția: pe branch deploy decide tot regula pe căi', () => {
  const base = g('rev-parse', 'HEAD')
  const head = commit({ 'docs/p6.md': '1' }, 'docs [deploy]')
  const env = { CONTEXT: 'branch-deploy', CACHED_COMMIT_REF: base, COMMIT_REF: head }
  assert.equal(run(env).code, SKIP)
  assert.equal(run({ ...env, INCOMING_HOOK_TITLE: 'publica' }).code, SKIP)
})
test('NI18: [skip ignore] doar în CORP → SKIP pe producție; pe branch deploy rămâne ocolire', () => {
  const base = g('rev-parse', 'HEAD')
  const head = commit({ 'docs/p7.md': '1' }, 'titlu\n\nOcolirea veche era [skip ignore].')
  const env = { CACHED_COMMIT_REF: base, COMMIT_REF: head }
  assert.equal(run({ ...env, CONTEXT: 'production' }).code, SKIP)
  assert.equal(run({ ...env, CONTEXT: 'branch-deploy' }).code, BUILD)
})

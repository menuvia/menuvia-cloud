// tests/functions/worker-config.test.js
// Configurația Worker-ului Cloudflare: cloudflare/wrangler.json, _headers,
// _redirects, inventarul de mediu și cele două workflow-uri. Multe greșeli de aici
// nu dau nicio eroare: o rută uitată întoarce pagina aplicației cu 200, o variabilă
// pusă de mână în panou dispare la următoarea publicare, o dată de compatibilitate
// mai veche golește `process.env`.
//
//   WC1  runtime-ul: dată de compatibilitate fixată și `nodejs_compat` explicit;
//        proba din CI rulează pe exact același runtime ca producția.
//   WC2  rutarea: căile Worker-ului acoperă aliasurile din cod și redirecturile 200
//        din netlify.toml; /assets/* trece prin Worker, care dă 404 pe un fișier
//        lipsă (WA14); restul e SPA.
//   WC3  `vars`: doar valori publice, doar șiruri, `CRON_ENABLED` oprit, cele trei
//        adrese egale; fără `keep_vars`, id de cont sau rute scrise aici.
//   WC4  suprafața publică: fără adrese de previzualizare, jurnale fără antetele
//        cererilor, CPU explicit.
//   WC5  mediul: orice variabilă citită de funcții sau de dispecer e în `vars` sau în
//        env-inventory.json, inventarul nu are intrări moarte, iar runbook-ul le
//        numește pe toate.
//   WC6  _headers = [[headers]] din netlify.toml; _redirects = 301-urile din
//        netlify.toml; niciunul în public/ (l-ar citi și Netlify).
//   WC7  wrangler: aceeași versiune exactă peste tot, mereu prin npx fixat.
//   WC8  publicarea: doar manuală, doar de pe vârful lui main, doar cu configurația
//        de producție; pașii care hotărăsc sunt comparați cuvânt cu cuvânt, porțile
//        din bash se și rulează; nicio altă comandă wrangler în vreun workflow;
//        cheia Cloudflare ajunge doar în pașii care o folosesc; build-ul primește
//        toate variabilele pe care le citește pagina.
//   WC9  preflight.mjs refuză substituentul și orice adresă care nu e o origine https.
//   WC10 smoke-health.mjs cere commit-ul publicat (altfel Netlify, cu același
//        /health, ar trece) și judecă forma răspunsului, nu codul HTTP.
//   WC11 needs-rollback.mjs cere revenirea doar când adresa servește chiar versiunea
//        publicată; altfel o versiune bună ar fi dată jos din cauza unui domeniu nelegat.
//
// Rulează în jobul „Bridge tests" (node --test, fără dependențe).
'use strict'

const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const { execFileSync, spawn, spawnSync } = require('node:child_process')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const { ALIASES, ASSETS_PREFIX, FN_PREFIX } = require('../../cloudflare/lib/dispatch.cjs')

const ROOT = path.join(__dirname, '..', '..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const config = JSON.parse(read('cloudflare/wrangler.json'))
const probe = JSON.parse(read('cloudflare/probe/wrangler.json'))
const toml = read('netlify.toml')

/** Blocurile `[[redirects]]` din netlify.toml. */
function netlifyRedirects() {
  const re = /\[\[redirects\]\]\s+from\s*=\s*"([^"]+)"\s+to\s*=\s*"([^"]+)"\s+status\s*=\s*(\d+)/g
  return [...toml.matchAll(re)].map(([, from, to, status]) => ({ from, to, status: Number(status) }))
}

/** `[[headers]]` din netlify.toml: cale → { antet: valoare }, cu spațiile comprimate. */
function netlifyHeaders() {
  const out = {}
  for (const block of toml.split('[[headers]]').slice(1)) {
    const body = block.split(/^\[(?!headers\.values)/m)[0].replace(/^\s*#.*$/gm, '')
    const values = {}
    for (const m of body.matchAll(/^\s*([\w-]+)\s*=\s*(?:"([^"]*)"|'''([\s\S]*?)''')/gm)) {
      if (m[1] !== 'for') values[m[1]] = (m[2] ?? m[3]).replace(/\s+/g, ' ').trim()
    }
    out[body.match(/^\s*for\s*=\s*"([^"]+)"/m)[1]] = values
  }
  return out
}

/** Fișierul `_headers` al Cloudflare: cale → { antet: valoare }. */
function cloudflareHeaders() {
  const out = {}
  let current
  for (const line of read('cloudflare/_headers').split('\n')) {
    if (line.trim() === '' || line.startsWith('#')) continue
    if (!line.startsWith(' ')) {
      assert.equal(line in out, false, `regulă repetată: ${line}`)
      current = out[line] = {}
      continue
    }
    const [, name, value] = line.match(/^ {2}([\w-]+): (.+)$/)
    assert.equal(name in current, false, `antet repetat: ${name}`)
    current[name] = value
  }
  return out
}

describe('wrangler.json', () => {
  it('WC1: runtime fixat, același în probă', () => {
    assert.match(config.compatibility_date, /^\d{4}-\d{2}-\d{2}$/)
    assert.ok(config.compatibility_date >= '2026-08-04', 'process.env și node:https cer o dată mai nouă')
    assert.deepEqual(config.compatibility_flags, ['nodejs_compat'])
    assert.equal(probe.compatibility_date, config.compatibility_date)
    assert.deepEqual(probe.compatibility_flags, config.compatibility_flags)
    assert.ok(fs.existsSync(path.join(ROOT, 'cloudflare', config.main)))
  })

  it('WC2: căile Worker-ului acoperă aliasurile, redirecturile 200 și /assets/', () => {
    assert.equal(config.assets.directory, '../dist')
    assert.equal(config.assets.binding, 'ASSETS')
    assert.equal(config.assets.not_found_handling, 'single-page-application')
    assert.deepEqual([...config.assets.run_worker_first].sort(), [`${FN_PREFIX}*`, `${ASSETS_PREFIX}*`, ...ALIASES.keys()].sort())
    const rewrites = netlifyRedirects().filter((r) => r.status === 200 && r.to.startsWith(FN_PREFIX))
    assert.ok(rewrites.length >= 2, 'parserul nu mai vede redirecturile din netlify.toml')
    for (const { from, to } of rewrites) assert.equal(ALIASES.get(from), to.slice(FN_PREFIX.length), from)
  })

  it('WC3: vars publice, șiruri, cron oprit, adrese egale', () => {
    const { vars } = config
    assert.deepEqual(Object.keys(vars).sort(), ['APP_URL', 'CRON_ENABLED', 'URL', 'VITE_APP_URL'])
    for (const [name, value] of Object.entries(vars)) assert.equal(typeof value, 'string', name)
    assert.equal(vars.CRON_ENABLED, 'false', 'cron-urile se pornesc într-un PR separat, la comutare')
    assert.equal(vars.APP_URL, vars.VITE_APP_URL)
    assert.equal(vars.APP_URL, vars.URL)
    // Setări care ar face configurația comisă să nu mai fie sursa de adevăr, sau
    // care ar publica id-ul contului.
    for (const key of ['keep_vars', 'account_id', 'env', 'route', 'routes', 'secrets']) {
      assert.equal(key in config, false, key)
    }
  })

  it('WC4: suprafața publică și limitele', () => {
    assert.equal(config.preview_urls, false, 'adresele de previzualizare folosesc cheile de producție')
    assert.equal(config.workers_dev, true)
    assert.equal(config.observability.enabled, true)
    assert.equal(config.observability.logs.enabled, true)
    assert.equal(config.observability.logs.invocation_logs, false, 'jurnalul de invocare ar păstra antetele cu chei')
    assert.ok(Number.isInteger(config.limits.cpu_ms) && config.limits.cpu_ms >= 30_000)
    // Proba nu are voie să ajungă pe o adresă publică.
    assert.equal(probe.workers_dev, false)
    assert.equal(probe.preview_urls, false)
    assert.notEqual(probe.name, config.name)
  })
})

describe('mediul', () => {
  const inventory = JSON.parse(read('cloudflare/env-inventory.json'))
  const FUNCTIONS = 'netlify/functions'
  const sources = [
    ...fs.readdirSync(path.join(ROOT, FUNCTIONS)).filter((f) => f.endsWith('.js')).map((f) => `${FUNCTIONS}/${f}`),
    ...fs.readdirSync(path.join(ROOT, FUNCTIONS, 'lib')).filter((f) => f.endsWith('.js')).map((f) => `${FUNCTIONS}/lib/${f}`),
  ]
  const providers = [...read(`${FUNCTIONS}/ai-config.js`).match(/^const PROVIDERS = \[(.+)\]$/m)[1].matchAll(/'(\w+)'/g)]
    .map((m) => m[1].toUpperCase())

  /** Numele de mediu citite într-un fișier. Aruncă pe o citire pe care nu o înțelege. */
  function envNames(src, file) {
    const code = src.replace(/^\s*(\/\/|\*|\/\*).*$/gm, '').replace(/\s\/\/ .*$/gm, '')
    const names = []
    let understood = 0
    const take = (re, each) => {
      for (const m of code.matchAll(re)) {
        understood++
        names.push(...each(m))
      }
    }
    take(/process\.env\.([A-Z][A-Z0-9_]*)/g, (m) => [m[1]])
    take(/process\.env\[`PLATFORM_\$\{[^}]+\}_KEY`\]/g, () => providers.map((p) => `PLATFORM_${p}_KEY`))
    take(/hasOwnProperty\.call\(process\.env, '([A-Z0-9_]+)'\)/g, (m) => [m[1]])
    take(/(?:const|let)\s*\{([^{}]+)\}\s*=\s*process\.env\b/g, (m) =>
      m[1].split(',').map((n) => n.trim()).filter(Boolean),
    )
    // lib/appUrl.js citește cheile primite de la apelant (`keys: [...]`).
    take(/opts\.env \|\| process\.env/g, () => [])
    for (const m of code.matchAll(/(?:\bkeys: |DEFAULT_KEYS = )\[([^\]]*)\]/g)) {
      names.push(...[...m[1].matchAll(/'(\w+)'/g)].map((k) => k[1]))
    }
    assert.equal(understood, code.split('process.env').length - 1, `${file}: o citire de process.env pe care testul nu o înțelege`)
    for (const n of names) assert.match(n, /^[A-Z][A-Z0-9_]*$/, `${file}: ${n}`)
    return names
  }

  const used = new Set(sources.flatMap((f) => envNames(read(f), f)))
  for (const m of read('cloudflare/lib/dispatch.cjs').matchAll(/\benv\.([A-Z][A-Z0-9_]+)/g)) {
    if (m[1] !== config.assets.binding) used.add(m[1])
  }

  it('WC5: controlul scanării', () => {
    assert.ok(sources.length > 30, `prea puține fișiere: ${sources.length}`)
    for (const name of ['SUPABASE_URL', 'STRIPE_TRIAL_DAYS', 'PLATFORM_GEMINI_KEY', 'DB_SIZE_LIMIT_BYTES', 'URL', 'APP_URL', 'SMSO_SENDER', 'CRON_TRIGGER_KEY']) {
      assert.ok(used.has(name), `scanarea nu vede ${name}`)
    }
    assert.throws(() => envNames('const x = process.env[cheie]', 'x.js'), /nu o înțelege/)
    assert.throws(() => envNames('const { A: b } = process.env', 'x.js'))
  })

  it('WC5: orice variabilă citită e în vars sau în inventar, și invers', () => {
    const known = [...Object.keys(config.vars), ...Object.keys(inventory.secrets), ...Object.keys(inventory.optional)]
    assert.equal(new Set(known).size, known.length, 'nume în două liste')
    assert.deepEqual([...used].sort(), known.sort())
    for (const [name, why] of Object.entries({ ...inventory.secrets, ...inventory.optional })) {
      assert.ok(why.length > 15, `${name}: fără explicație`)
    }
  })

  it('WC5: runbook-ul numește fiecare variabilă', () => {
    const runbook = read('docs/CLOUDFLARE_RUNBOOK.md')
    const missing = Object.keys({ ...inventory.secrets, ...inventory.optional }).filter((n) => !runbook.includes(`\`${n}\``))
    assert.deepEqual(missing, [])
  })
})

describe('_headers și _redirects', () => {
  it('WC6: antetele sunt cele din netlify.toml', () => {
    const theirs = netlifyHeaders()
    assert.deepEqual(Object.keys(theirs), ['/*', '/assets/*', '/sw.js', '/manifest.json'])
    assert.equal(Object.keys(theirs['/*']).length, 7, 'parserul nu mai vede toate antetele')
    const ours = cloudflareHeaders()
    assert.deepEqual(ours, theirs)
    // Valorile din reguli care se potrivesc împreună se lipesc, nu se suprascriu.
    assert.equal('Cache-Control' in ours['/*'], false)
    for (const line of read('cloudflare/_headers').split('\n')) assert.ok(line.length < 2000, 'linie peste limita Cloudflare')
  })

  it('WC6: redirecturile 301 sunt cele din netlify.toml', () => {
    const permanent = netlifyRedirects().filter((r) => r.status === 301)
    assert.ok(permanent.length >= 1)
    const lines = read('cloudflare/_redirects').split('\n').filter((l) => l && !l.startsWith('#'))
    // Netlify potrivește și varianta cu slash final; Cloudflare are nevoie de ambele.
    assert.deepEqual(lines, permanent.flatMap((r) => [`${r.from} ${r.to} 301`, `${r.from}/ ${r.to} 301`]))
  })

  it('WC6: fișierele nu stau în public/', () => {
    for (const f of ['_headers', '_redirects']) assert.equal(fs.existsSync(path.join(ROOT, 'public', f)), false, f)
  })
})

describe('workflow-urile', () => {
  const workflows = fs
    .readdirSync(path.join(ROOT, '.github/workflows'))
    .filter((f) => /\.ya?ml$/.test(f))
    .map((f) => ({ f, text: read(`.github/workflows/${f}`) }))
  const code = (text) => text.replace(/^\s*#.*$/gm, '')

  it('WC7: o singură versiune de wrangler, exactă, prin npx', () => {
    const files = [
      ...workflows.map(({ f, text }) => ({ f, text: code(text) })),
      { f: 'docs/CLOUDFLARE_RUNBOOK.md', text: read('docs/CLOUDFLARE_RUNBOOK.md') },
    ]
    const versions = new Set()
    let calls = 0
    for (const { f, text } of files) {
      for (const m of text.matchAll(/npx[^\n]*?wrangler\S*/g)) {
        calls++
        const pinned = m[0].match(/^npx --yes wrangler@(\d+\.\d+\.\d+)$/)
        assert.ok(pinned, `${f}: ${m[0]}`)
        versions.add(pinned[1])
      }
      // Nicio chemare care să ia o versiune instalată sau „cea mai nouă".
      assert.doesNotMatch(text, /(^|[\s;&|])wrangler (deploy|dev|rollback|secret|versions)/m, f)
    }
    assert.ok(calls >= 5, `prea puține chemări văzute: ${calls}`)
    assert.deepEqual([...versions], ['4.171.0'])
    const pkg = JSON.parse(read('package.json'))
    assert.equal('wrangler' in { ...pkg.dependencies, ...pkg.devDependencies }, false)
  })

  // Pașii unui workflow cu un singur job, cu tot ce au. Aruncă pe orice cheie sau
  // formă pe care nu o cunoaște: un `continue-on-error` sărit la citire ar fi exact
  // slăbirea pe care o caută WC8. Comentariile (și cele din `run:`) se scot.
  const STEP_KEYS = new Set(['name', 'id', 'if', 'uses', 'timeout-minutes', 'run', 'env', 'with'])
  function parseSteps(text) {
    const [head, body] = code(text).split(/^ {4}steps:\n/m)
    assert.ok(body, 'pașii nu se mai găsesc')
    const steps = []
    let into = null // unde se adună rândurile indentate: `run` (listă) sau env/with (obiect)
    for (const line of body.split('\n')) {
      if (line.trim() === '') continue
      const field = line.match(/^ {6}(- | {2})([\w-]+):(?: (.*))?$/)
      if (field) {
        const [, lead, key, value = ''] = field
        if (lead === '- ') steps.push({})
        const step = steps.at(-1)
        assert.ok(STEP_KEYS.has(key) && !(key in step), `cheie neașteptată: ${line}`)
        into = value === '|' ? [] : value === '' ? {} : null
        step[key] = into ?? value
        if (key === 'run' && into === null) step.run = [value]
        continue
      }
      const inner = line.match(/^ {10}(.*)$/)
      assert.ok(inner && into, `rând neînțeles: ${line}`)
      if (Array.isArray(into)) into.push(inner[1])
      else {
        const [, name, value] = inner[1].match(/^([\w-]+): (.+)$/)
        into[name] = value
      }
    }
    return { head: head.replace(/\n{2,}/g, '\n').trim(), steps }
  }
  const text = (f) => workflows.find((w) => w.f === f).text
  // Citit în teste, nu aici: o excepție în `describe` ar ascunde testele grupului.
  const readDeploy = () => parseSteps(text('deploy-cloudflare.yml'))
  const stepNamed = (name) => {
    const found = readDeploy().steps.filter((s) => s.name === name)
    assert.equal(found.length, 1, name)
    return found[0]
  }

  // Textul exact, nu un fragment: un `|| true`, un `--var` sau un drept în plus la
  // finalul rândului trece de orice căutare și stinge poarta.
  const READY = "steps.gate.outputs.ready == 'true'"
  const TOKEN_ENV = {
    CLOUDFLARE_API_TOKEN: '${{ secrets.CLOUDFLARE_API_TOKEN }}',
    CLOUDFLARE_ACCOUNT_ID: '${{ secrets.CLOUDFLARE_ACCOUNT_ID }}',
    WRANGLER_SEND_METRICS: "'false'",
  }
  const ORIGIN_ENV = { ORIGIN: '${{ steps.preflight.outputs.origin }}' }

  it('WC8: publicarea e manuală, de pe main, doar cu drept de citire', () => {
    assert.equal(
      readDeploy().head,
      [
        'name: Deploy Cloudflare',
        'on:',
        '  workflow_dispatch:',
        'permissions:',
        '  contents: read',
        'concurrency:',
        '  group: deploy-cloudflare',
        '  cancel-in-progress: false',
        'jobs:',
        '  deploy:',
        '    name: Build + publicare + verificare',
        "    if: github.ref == 'refs/heads/main'",
        '    runs-on: ubuntu-latest',
        '    timeout-minutes: 20',
        '    environment: production',
      ].join('\n'),
    )
  })

  it('WC8: pașii care hotărăsc ce ajunge live, cuvânt cu cuvânt', () => {
    const order = [
      'Verifică secretele (ieșire curată dacă lipsesc)',
      undefined,
      undefined,
      'Refuză adresa-substituent',
      'Build',
      'Refuză un commit care nu mai e vârful lui main',
      'Publicare',
      'Verificare după publicare',
      'Versiunea nouă e la vizitatori?',
      'Revenire la versiunea anterioară',
    ]
    const { steps } = readDeploy()
    assert.deepEqual(steps.map((s) => s.name), order)
    // Commit-ul publicat e cel al rulării, nu o ramură aleasă la checkout.
    assert.match(steps[1].uses, /^actions\/checkout@/)
    assert.equal('with' in steps[1], false)
    // Fără secrete, tot ce e după poartă se sare.
    for (const step of steps.slice(1, 7)) assert.equal(step.if, READY, step.name ?? step.uses)

    assert.deepEqual(steps[3], {
      name: 'Refuză adresa-substituent',
      id: 'preflight',
      if: READY,
      run: ['node cloudflare/scripts/preflight.mjs >> "$GITHUB_OUTPUT"'],
    })
    assert.deepEqual(stepNamed('Build').run, [
      'npm ci --no-audit --no-fund',
      'npm run build',
      'cp cloudflare/_headers cloudflare/_redirects dist/',
      'echo "$GITHUB_SHA" > dist/cf-release.txt',
    ])
    assert.deepEqual(steps.slice(6), [
      {
        name: 'Publicare',
        id: 'deploy',
        if: READY,
        'timeout-minutes': '5',
        env: TOKEN_ENV,
        run: ['npx --yes wrangler@4.171.0 deploy --config cloudflare/wrangler.json'],
      },
      {
        name: 'Verificare după publicare',
        id: 'smoke',
        if: "always() && steps.deploy.outcome != 'skipped'",
        'timeout-minutes': '3',
        env: ORIGIN_ENV,
        run: ['node cloudflare/scripts/smoke-health.mjs "$ORIGIN" "$GITHUB_SHA"'],
      },
      {
        name: 'Versiunea nouă e la vizitatori?',
        id: 'live',
        if: "always() && steps.deploy.outcome != 'skipped' && steps.smoke.outcome != 'success'",
        env: ORIGIN_ENV,
        run: ['node cloudflare/scripts/needs-rollback.mjs "$ORIGIN" "$GITHUB_SHA" >> "$GITHUB_OUTPUT"'],
      },
      {
        name: 'Revenire la versiunea anterioară',
        if: "always() && steps.live.outputs.revert == 'true'",
        env: TOKEN_ENV,
        run: [
          'npx --yes wrangler@4.171.0 rollback --config cloudflare/wrangler.json --yes \\',
          '  --message "revenire automata, verificarea dupa publicare a picat"',
          'echo "::warning::A revenit versiunea anterioară, cu CRON_ENABLED-ul ei (docs/CLOUDFLARE_RUNBOOK.md, secțiunea 11)."',
        ],
      },
    ])
    // `npm ci` rulează codul dependențelor: cheia Cloudflare nu are ce căuta acolo.
    const withToken = steps.filter((s) => JSON.stringify(s).includes('CLOUDFLARE_API_TOKEN')).map((s) => s.name)
    assert.deepEqual(withToken, [order[0], 'Publicare', 'Revenire la versiunea anterioară'])
  })

  it('WC8: cititorul de pași aruncă pe ce nu cunoaște', () => {
    const wf = (...lines) => ['jobs:', '  a:', '    steps:', '      - name: x', ...lines].join('\n')
    assert.deepEqual(parseSteps(wf('        run: a # b')).steps, [{ name: 'x', run: ['a # b'] }])
    for (const line of ['        continue-on-error: true', '        shell: sh', '        name: y', '          pierdut']) {
      assert.throws(() => parseSteps(wf(line)), line)
    }
  })

  it('WC8: poarta de secrete și cea de commit, rulate', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'worker-publicare-'))
    const git = (cwd, ...args) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], {
        cwd,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim()
    try {
      // Ca în GitHub Actions: `bash -e`.
      const run = (step, cwd, env) => {
        const output = path.join(dir, 'output')
        fs.writeFileSync(output, '')
        const res = spawnSync('bash', ['-e', '-c', step.run.join('\n')], {
          cwd,
          encoding: 'utf8',
          env: { PATH: process.env.PATH, HOME: dir, GITHUB_OUTPUT: output, ...env },
        })
        return { status: res.status, log: res.stdout, output: fs.readFileSync(output, 'utf8') }
      }

      const [gate] = readDeploy().steps
      const cloudflare = { CLOUDFLARE_API_TOKEN: 'a', CLOUDFLARE_ACCOUNT_ID: 'b' }
      const supabase = { VITE_SUPABASE_URL: 'c', VITE_SUPABASE_ANON_KEY: 'd' }
      assert.deepEqual(Object.keys(gate.env).sort(), Object.keys({ ...cloudflare, ...supabase }).sort())
      for (const env of [{}, supabase, { ...cloudflare, CLOUDFLARE_ACCOUNT_ID: '' }]) {
        const inert = run(gate, dir, env)
        assert.deepEqual([inert.status, inert.output], [0, 'ready=false\n'])
      }
      assert.equal(run(gate, dir, cloudflare).status, 1)
      assert.deepEqual(run(gate, dir, { ...cloudflare, ...supabase }).output, 'ready=true\n')

      const tip = stepNamed('Refuză un commit care nu mai e vârful lui main')
      const origin = path.join(dir, 'origin')
      const clone = path.join(dir, 'clone')
      fs.mkdirSync(origin)
      git(origin, 'init', '-q', '-b', 'main')
      git(origin, 'commit', '-q', '--allow-empty', '-m', 'unu')
      const old = git(origin, 'rev-parse', 'HEAD')
      git(dir, 'clone', '-q', origin, clone)
      assert.equal(run(tip, clone, { GITHUB_SHA: old }).status, 0)
      // Main a mers mai departe după clonare: „Re-run" pe rularea veche e refuzat.
      git(origin, 'commit', '-q', '--allow-empty', '-m', 'doi')
      const stale = run(tip, clone, { GITHUB_SHA: old })
      assert.equal(stale.status, 1)
      assert.match(stale.log, /^::error::.*rulare nouă/)
      assert.equal(run(tip, clone, { GITHUB_SHA: git(origin, 'rev-parse', 'HEAD') }).status, 0)
      // Fără răspuns de la origin nu se publică.
      git(clone, 'remote', 'set-url', 'origin', path.join(dir, 'lipsa'))
      assert.equal(run(tip, clone, { GITHUB_SHA: old }).status, 1)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('WC8: nicio altă comandă wrangler, nicăieri', () => {
    const allowed = {
      'cloudflare.yml': [
        'npx --yes wrangler@4.171.0 deploy --dry-run --config cloudflare/wrangler.json --outdir "$RUNNER_TEMP/bundle"',
        'npx --yes wrangler@4.171.0 dev --config cloudflare/wrangler.json --ip 127.0.0.1 --port 8787 --inspector-port 9230 --show-interactive-dev-session=false > "$RUNNER_TEMP/worker.log" 2>&1 &',
        'npx --yes wrangler@4.171.0 dev --config cloudflare/probe/wrangler.json --ip 127.0.0.1 --port 8788 --inspector-port 9231 --show-interactive-dev-session=false > "$RUNNER_TEMP/probe.log" 2>&1 &',
      ],
      'deploy-cloudflare.yml': [
        'npx --yes wrangler@4.171.0 deploy --config cloudflare/wrangler.json',
        'npx --yes wrangler@4.171.0 rollback --config cloudflare/wrangler.json --yes --message "revenire automata, verificarea dupa publicare a picat"',
      ],
    }
    const seen = {}
    for (const { f, text: raw } of workflows) {
      const lines = code(raw).replace(/\s*\\\n\s*/g, ' ').split('\n')
      const calls = lines.filter((l) => l.includes('wrangler')).map((l) => l.trim().replace(/^(- )?run: /, ''))
      if (calls.length) seen[f] = calls
    }
    assert.deepEqual(seen, allowed)
    // Nici pe altă cale: cheia există într-un singur workflow, iar npm nu o știe.
    assert.deepEqual(workflows.filter((w) => /CLOUDFLARE_|api\.cloudflare\.com/.test(code(w.text))).map((w) => w.f), ['deploy-cloudflare.yml'])
    assert.doesNotMatch(JSON.stringify(JSON.parse(read('package.json')).scripts), /wrangler|cloudflare/)
    // Proba din CI nu poate fi redusă la un avertisment.
    for (const f of Object.keys(allowed)) assert.doesNotMatch(code(text(f)), /continue-on-error|\|\| *(true|:)/, f)
  })

  it('WC8: pagina primește aceleași variabile de build ca pe celelalte gazde', () => {
    const { env } = stepNamed('Build')
    const readBySrc = new Set()
    const walk = (dir) => {
      for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
        if (e.isDirectory()) e.name === '__tests__' || walk(`${dir}/${e.name}`)
        else if (/\.tsx?$/.test(e.name)) {
          for (const m of read(`${dir}/${e.name}`).matchAll(/\benv\.(VITE_[A-Z0-9_]+)/g)) readBySrc.add(m[1])
        }
      }
    }
    walk('src')
    // Cele care lipsesc deliberat.
    const without = {
      VITE_POSTHOG_KEY: 'analytics e oprit pe Worker până la comutare (registrul PE)',
      VITE_POSTHOG_HOST: 'împreună cu cheia',
      VITE_FUNCTIONS_BASE: 'portiță; nicio gazdă nu o setează',
    }
    for (const name of Object.keys(without)) assert.ok(readBySrc.has(name), `scutire moartă: ${name}`)
    assert.ok(readBySrc.size >= 10, `scanarea vede prea puține variabile: ${[...readBySrc]}`)
    assert.deepEqual(
      Object.keys(env).filter((n) => n.startsWith('VITE_')).sort(),
      [...readBySrc].filter((n) => !(n in without)).sort(),
    )
  })
})

describe('scripturile de publicare', () => {
  it('WC9: preflight.mjs', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'worker-preflight-'))
    try {
      fs.mkdirSync(path.join(dir, 'scripts'))
      const script = path.join(dir, 'scripts', 'preflight.mjs')
      fs.copyFileSync(path.join(ROOT, 'cloudflare/scripts/preflight.mjs'), script)
      const run = (vars) => {
        fs.writeFileSync(path.join(dir, 'wrangler.json'), JSON.stringify({ vars }))
        return spawnSync(process.execPath, [script], { encoding: 'utf8' })
      }
      const all = (url) => ({ APP_URL: url, VITE_APP_URL: url, URL: url })
      const good = run(all('https://exemplu.test'))
      assert.equal(good.status, 0, good.stderr)
      assert.equal(good.stdout, 'origin=https://exemplu.test\n')
      const refused = {
        substituent: { APP_URL: 'https://PLACEHOLDER.invalid', VITE_APP_URL: 'https://PLACEHOLDER.invalid', URL: 'https://PLACEHOLDER.invalid' },
        'alt domeniu .invalid': all('https://exemplu.invalid'),
        'http fără s': all('http://exemplu.test'),
        'slash final': all('https://exemplu.test/'),
        'cu cale': all('https://exemplu.test/app'),
        gol: all(''),
        diferite: { ...all('https://exemplu.test'), URL: 'https://altul.test' },
        lipsă: {},
      }
      for (const [label, vars] of Object.entries(refused)) {
        const res = run(vars)
        assert.equal(res.status, 1, label)
        assert.equal(res.stdout, '', label)
        assert.match(res.stderr, /^::error::/, label)
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('WC10: smoke-health.mjs', async () => {
    const script = path.join(ROOT, 'cloudflare/scripts/smoke-health.mjs')
    const ts = '2026-01-01T00:00:00Z'
    let respond
    const server = http.createServer((req, res) => respond(req, res))
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const run = (attempts, release = 'abc123') =>
      new Promise((resolve) => {
        const origin = `http://127.0.0.1:${server.address().port}`
        const child = spawn(process.execPath, [script, origin, release, String(attempts), '1'])
        child.on('close', resolve)
      })
    const serve = (health, marker = 'abc123\n') => (req, res) => {
      if (req.url === '/cf-release.txt') return res.end(marker)
      if (req.url === '/health') return health(req, res)
      res.writeHead(404)
      res.end()
    }
    const json = (status, body) => (_req, res) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    const healthy = json(200, { status: 'ok', checks: { db: 'ok' }, ts })
    try {
      // 503 cu forma corectă = Worker sănătos, bază sau cron încă nepuse.
      respond = serve(json(503, { status: 'degraded', checks: { db: 'down' }, ts }))
      assert.equal(await run(1), 0)
      respond = serve(healthy)
      assert.equal(await run(1), 0)
      // Se încearcă din nou: propagarea durează câteva secunde.
      let hits = 0
      respond = serve((req, res) => (++hits < 3 ? json(500, {})(req, res) : healthy(req, res)))
      assert.equal(await run(3), 0)

      const page = (_req, res) => res.end('<!doctype html>')
      const bad = {
        'altă versiune': serve(healthy, 'alt-commit\n'),
        // Netlify: /health identic, dar fișierul de versiune e pagina aplicației.
        'gazda veche': (req, res) => (req.url === '/health' ? healthy : page)(req, res),
        'pagina aplicației la /health': serve(page),
        'câmp în plus': serve(json(200, { status: 'ok', checks: { db: 'ok' }, ts, config: {} })),
        'fără db': serve(json(200, { status: 'ok', checks: {}, ts })),
        null: serve(json(200, null)),
        redirect: serve((_req, res) => {
          res.writeHead(302, { location: 'https://exemplu.test' })
          res.end()
        }),
      }
      for (const [label, handler] of Object.entries(bad)) {
        respond = handler
        assert.equal(await run(1), 1, label)
      }
      // Fără commit de comparat, un marcaj gol nu trece.
      respond = serve(healthy, '')
      assert.equal(await run(1, ''), 1)
    } finally {
      server.close()
      server.closeAllConnections()
    }
  })

  it('WC11: needs-rollback.mjs', async () => {
    const script = path.join(ROOT, 'cloudflare/scripts/needs-rollback.mjs')
    let respond
    const server = http.createServer((req, res) => {
      assert.equal(req.url, '/cf-release.txt')
      respond(res)
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const origin = `http://127.0.0.1:${server.address().port}`
    const run = (args) =>
      new Promise((resolve) => {
        const child = spawn(process.execPath, [script, ...args])
        let stdout = ''
        child.stdout.on('data', (c) => (stdout += c))
        child.on('close', (status) => resolve({ status, stdout }))
      })
    try {
      // Versiunea nouă e la vizitatori: revine cea dinainte.
      respond = (res) => res.end('abc123\n')
      assert.deepEqual(await run([origin, 'abc123', '1', '1']), { status: 0, stdout: 'revert=true\n' })
      let hits = 0
      respond = (res) => res.end(++hits < 3 ? 'vechi\n' : 'abc123\n')
      assert.equal((await run([origin, 'abc123', '3', '1'])).stdout, 'revert=true\n', 'propagarea durează')

      const elsewhere = {
        'versiunea dinainte': (res) => res.end('vechi\n'),
        'pagina aplicației (altă gazdă)': (res) => res.end('<!doctype html>'),
        'nu există': (res) => {
          res.writeHead(404)
          res.end('abc123')
        },
        redirect: (res) => {
          res.writeHead(302, { location: 'https://exemplu.test' })
          res.end()
        },
      }
      for (const [label, handler] of Object.entries(elsewhere)) {
        respond = handler
        assert.deepEqual(await run([origin, 'abc123', '2', '1']), { status: 0, stdout: 'revert=false\n' }, label)
      }
      // Adresă care nu răspunde deloc și commit lipsă: tot fără revenire, tot cu 0.
      assert.deepEqual(await run(['http://127.0.0.1:1', 'abc123', '2', '1']), { status: 0, stdout: 'revert=false\n' })
      respond = (res) => res.end('')
      assert.deepEqual(await run([origin, '', '1', '1']), { status: 0, stdout: 'revert=false\n' })
    } finally {
      server.close()
      server.closeAllConnections()
    }
  })

  it('scripturile rulează pe Node fără dependențe', () => {
    for (const f of ['cloudflare/scripts/gen-registry.mjs', 'cloudflare/scripts/needs-rollback.mjs', 'cloudflare/scripts/preflight.mjs', 'cloudflare/scripts/smoke-health.mjs', 'cloudflare/probe/run.mjs']) {
      execFileSync(process.execPath, ['--check', path.join(ROOT, f)])
      for (const m of read(f).matchAll(/^import .* from '([^']+)'/gm)) assert.match(m[1], /^node:/, `${f}: ${m[1]}`)
    }
  })
})

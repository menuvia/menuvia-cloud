#!/usr/bin/env node
'use strict';

// ═════════════════════════════════════════════════════════════════════════════
// Menuvia Bridge — proces local care leagă coada fiscală Supabase de FiscalNet.
//
// Flux (contract RPC: mig 030 + mig 045):
//   1. bridge_validate_device  → confirmă device_secret, aflăm restaurant_name
//   2. bridge_get_pending      → ridicăm bonurile `pending`
//   3. bridge_claim_receipt    → claim atomic pending→sent (anti dublă-trimitere)
//   4. sendReceipt (FiscalNet) → tipărim bonul (API primar / fișiere fallback)
//   5. bridge_confirm_receipt  → raportăm rezultatul final (success/error + NRBON)
//   + heartbeat periodic (bridge_heartbeat) ca dashboard-ul să știe „online".
//
// Rulare:  node menuvia-bridge.js   (config din config.json sau variabile env)
// ═════════════════════════════════════════════════════════════════════════════

const { loadConfig } = require('./lib/config');
const { rpc, firstRow } = require('./lib/supabase');
const { sendReceipt } = require('./lib/fiscalnet');
const { printTicket } = require('./lib/kitchenPrinter');
const { sleep, log } = require('./lib/util');
const { wizardDefaults, maskSecret } = require('./lib/setupDefaults');

async function validateDevice(cfg) {
  const row = firstRow(await rpc(cfg, 'bridge_validate_device', { p_device_secret: cfg.deviceSecret }));
  if (!row || !row.restaurant_id) throw new Error('Device secret respins de server');
  return row;
}

// Un ciclu: ridică pending, procesează-le pe rând. Întoarce câte a procesat.
async function processOnce(cfg) {
  const rows = await rpc(cfg, 'bridge_get_pending', {
    p_device_secret: cfg.deviceSecret,
    p_limit: cfg.batchLimit,
  });
  const pending = Array.isArray(rows) ? rows : [];

  for (const receipt of pending) {
    // Claim atomic: doar dacă e încă `pending`. Dacă alt bridge l-a luat → skip.
    const claimed = await rpc(cfg, 'bridge_claim_receipt', {
      p_device_secret: cfg.deviceSecret,
      p_receipt_id: receipt.id,
    });
    if (claimed !== true) {
      log('info', `Bon ${receipt.id} deja revendicat de alt bridge — skip`);
      continue;
    }

    let result;
    try {
      result = await sendReceipt(cfg, receipt);
    } catch (err) {
      result = { success: false, bonNumber: null, errorCode: 'BRIDGE_EXCEPTION', errorInfo: err.message };
    }

    // Raportăm mereu rezultatul — success sau error. Bonul `sent` fără confirm
    // ar fi prins altfel de bridge_mark_stale_as_error (cron), dar îl închidem aici.
    try {
      await rpc(cfg, 'bridge_confirm_receipt', {
        p_device_secret: cfg.deviceSecret,
        p_receipt_id: receipt.id,
        p_success: result.success,
        p_bon_number: result.bonNumber,
        p_error_code: result.errorCode,
        p_error_info: result.errorInfo,
      });
    } catch (err) {
      log('error', `confirm eșuat pentru bon ${receipt.id}`, err.message);
    }

    if (result.success) {
      log('info', `Bon ${receipt.id} tipărit ✓ (NRBON=${result.bonNumber})`);
    } else {
      log('warn', `Bon ${receipt.id} EROARE ${result.errorCode}`, result.errorInfo || '');
    }
  }
  return pending.length;
}

// Ciclul de TICHETE de bucătărie (mig 227) — coadă complet separată de cea
// fiscală; imprimanta termică, nu FiscalNet. Aceeași coregrafie:
// get_pending → claim atomic → print → confirm.
async function processKitchenOnce(cfg) {
  const rows = await rpc(cfg, 'bridge_get_pending_tickets', {
    p_device_secret: cfg.deviceSecret,
    p_limit: cfg.batchLimit,
  });
  const pending = Array.isArray(rows) ? rows : [];
  // Întoarce câte tichete a REVENDICAT, nu câte erau `pending`: un tichet pe
  // care serverul îl ține în spatele unuia mai vechi al aceleiași comenzi
  // (mig 333, reason `earlier_ticket_open`) rămâne `pending` — dacă am întoarce
  // pending.length, bucla principală n-ar mai dormi deloc și ar bate RPC-urile
  // fără pauză cât timp tichetul mai vechi e deschis.
  let claimedCount = 0;

  for (const ticket of pending) {
    const claimed = await rpc(cfg, 'bridge_claim_ticket', {
      p_device_secret: cfg.deviceSecret,
      p_ticket_id: ticket.id,
    });
    if (!claimed || claimed.claimed !== true) {
      if (claimed && claimed.reason === 'earlier_ticket_open') {
        log('info', `Tichet ${ticket.id} așteaptă un tichet mai vechi al comenzii — reîncerc la poll-ul următor`);
      } else if (claimed && claimed.reason === 'earlier_ticket_error') {
        // mig 333: un tichet mai vechi al comenzii e în EROARE (bucătăria nu
        // l-a primit) — așteaptă „Reîncearcă” / „Anulează” din BridgeTab.
        log('warn', `Tichet ${ticket.id} așteaptă un tichet mai vechi al comenzii, în EROARE — retrimite-l din panou`);
      } else if (claimed && claimed.reason === 'reprint_in_flight') {
        // mig 333: o retipărire MAI NOUĂ a comenzii e în tipărire; la succes
        // închide tichetul acesta (îl conține), la eșec el pleacă normal.
        log('info', `Tichet ${ticket.id} așteaptă rezultatul retipăririi comenzii — reîncerc la poll-ul următor`);
      } else {
        log('info', `Tichet ${ticket.id} deja revendicat — skip`);
      }
      continue;
    }
    claimedCount += 1;

    const result = await printTicket(cfg, ticket);

    try {
      await rpc(cfg, 'bridge_confirm_ticket', {
        p_device_secret: cfg.deviceSecret,
        p_ticket_id: ticket.id,
        p_success: result.success,
        p_error_code: result.errorCode,
        p_error_info: result.errorInfo,
      });
    } catch (err) {
      log('error', `confirm eșuat pentru tichet ${ticket.id}`, err.message);
    }

    if (result.success) {
      log('info', `Tichet ${ticket.id} tipărit ✓`);
    } else {
      log('warn', `Tichet ${ticket.id} EROARE ${result.errorCode}`, result.errorInfo || '');
    }
  }
  return claimedCount;
}

// Bucla fiscală rulează DOAR pe un PC cu FiscalNet. `fiscalnet.required=false`
// = PC doar pentru imprimanta de bucătărie (config.json-ul de Plan 2, C7a).
// `bridge_get_pending`/`bridge_claim_receipt` sunt pe RESTAURANT, nu pe device:
// un astfel de PC care ar revendica bonuri le-ar trimite la un FiscalNet care nu
// există (ECONNREFUSED, ne-ambiguu → `error`). După o trecere pe Planul 3 cu o
// casă înregistrată separat, ar fura cam jumătate din bonurile încasate și le-ar
// face să pice la întâmplare, iar „Retrimite” le-ar pune înapoi în aceeași cursă.
// Neridicate, ele rămân `pending` pentru casa de marcat reală (și vizibile în
// fila Bridge când casa lipsește). Lipsa câmpului = FiscalNet obligatoriu, ca
// înainte (configurile vechi și cele de Plan 3 nu-l au).
function fiscalEnabled(cfg) {
  return !(cfg.fiscalnet && cfg.fiscalnet.required === false);
}

function kitchenEnabled(cfg) {
  return Boolean(cfg.kitchen && cfg.kitchen.enabled);
}

// Un ciclu al buclei principale: ambele cozi CONCURENT (OPT-R2 — un FiscalNet
// lent nu mai ține tichetele de bucătărie în așteptare; cozi independente:
// tabele/RPC/hardware separate, mig 227 e NEfiscal → zero interacțiune
// anti-duplicat), fiecare doar dacă PC-ul o servește (fiscalEnabled /
// kitchenEnabled — bridge-urile fără secțiunea kitchen nu-și schimbă
// comportamentul). Doarme când nu s-a procesat NIMIC și întoarce câte a
// procesat. Exportat pentru teste (`sleepFn` injectabil), ca decizia „doarme /
// nu doarme” să fie verificabilă.
async function runCycle(cfg, sleepFn = sleep) {
  const [nf, nk] = await Promise.all([
    fiscalEnabled(cfg) ? processOnce(cfg) : Promise.resolve(0),
    kitchenEnabled(cfg) ? processKitchenOnce(cfg) : Promise.resolve(0),
  ]);
  const n = nf + nk;
  if (n === 0) await sleepFn(cfg.pollIntervalMs);
  return n;
}

// `--setup`: wizard interactiv la prima rulare — scrie config.json fără ca
// utilizatorul (non-tehnic) să editeze JSON manual. Dacă lângă executabil există
// deja un config.json (cel descărcat din panou, copiat de installer la PRIMA
// instalare — C7a; la o reinstalare installer-ul păstrează configul existent),
// valorile lui sunt cele implicite: Enter = păstrează; câmpurile pe care
// wizardul nu le întreabă se păstrează neatinse.
async function setup() {
  const fs = require('node:fs');
  const path = require('node:path');

  // Când rulează ca .exe împachetat (SEA/pkg), scriem lângă executabil ca autostart-ul
  // (cwd = system32) să găsească același config. În dev, scriem în cwd.
  const packaged = !process.argv[1] || !process.argv[1].endsWith('.js');
  const targetDir = packaged ? path.dirname(process.execPath) : process.cwd();
  const target = path.join(targetDir, 'config.json');

  let existing = {};
  if (fs.existsSync(target)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(target, 'utf8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) existing = parsed;
    } catch (err) {
      log('warn', `config.json existent ignorat (JSON invalid): ${err.message}`);
    }
  }
  const d = wizardDefaults(existing);

  // Interactiv (TTY) → readline linie-cu-linie. Ne-interactiv (pipe/fișier) → citim
  // tot stdin upfront, altfel readline/promises se blochează pe EOF fără să scrie.
  const isTTY = Boolean(process.stdin.isTTY);
  let rl = null;
  let queue = null;
  if (isTTY) {
    rl = require('node:readline/promises').createInterface({ input: process.stdin, output: process.stdout });
  } else {
    queue = fs.readFileSync(0, 'utf8').split('\n');
  }
  // `secret`: în prompt și în ecou apare doar coada cheii (`…a1b2`), nu cheia.
  const ask = async (q, def, opts = {}) => {
    const shown = opts.secret ? maskSecret(def) : def;
    const prompt = shown ? `${q} [${shown}]: ` : `${q}: `;
    let a;
    if (rl) {
      a = (await rl.question(prompt)).trim();
    } else {
      process.stdout.write(prompt);
      a = (queue.length ? queue.shift() : '').trim();
      process.stdout.write((a ? (opts.secret ? maskSecret(a) : a) : shown || '') + '\n');
    }
    return a || def || '';
  };

  log('info', 'Configurare Menuvia Bridge — apasă Enter pentru valoarea implicită.');
  if (Object.keys(existing).length) {
    log('info', `Am găsit ${target} — valorile lui sunt cele implicite (Enter = păstrează).`);
    // Installer-ul NU suprascrie un config existent (onlyifdoesntexist), iar un
    // config.json vechi rămas în Descărcări poate fi cel copiat la prima
    // instalare: coada cheii e singurul mod de a vedea ce dispozitiv păstrăm.
    if (d.deviceSecret) {
      log(
        'info',
        `Cheia dispozitivului din el se termină în ${maskSecret(d.deviceSecret)}. ` +
          'Dacă panoul îți arată altă cheie (dispozitiv înregistrat din nou), lipește-o pe cea nouă la „Device secret”.',
      );
    }
  }
  const cfg = {
    ...existing,
    supabaseUrl: await ask('Supabase URL', d.supabaseUrl),
    supabaseAnonKey: await ask('Supabase anon key (public)', d.supabaseAnonKey, { secret: true }),
    deviceSecret: await ask('Device secret (panou → Casă & tichete / Imprimantă bucătărie → Înregistrează)', d.deviceSecret, {
      secret: true,
    }),
    fiscalnet: { ...(existing.fiscalnet && typeof existing.fiscalnet === 'object' ? existing.fiscalnet : {}) },
  };
  // Pe un PC marcat „doar bucătărie" (config.json de Plan 2) întrebarea e
  // singura cale de a-l face casă de marcat după o trecere pe Planul 3 cu
  // FiscalNet instalat AICI: bucla nu ridică bonuri cât timp required=false
  // (runCycle), iar installer-ul nu mai înlocuiește un config existent.
  // Enter = rămâne doar bucătărie. Pe celelalte PC-uri întrebarea nu apare.
  let fiscalHere = d.fiscalRequired;
  if (!fiscalHere) {
    const a = (await ask('FiscalNet (casa de marcat) e instalat pe acest PC? (da/nu)', 'nu')).toLowerCase();
    fiscalHere = a === 'da' || a === 'yes' || a === 'y';
    if (fiscalHere) delete cfg.fiscalnet.required;
  }
  if (fiscalHere) {
    const mode = (await ask('Transport (api/file)', d.fiscalMode)).toLowerCase();
    cfg.fiscalnet.mode = mode === 'file' ? 'file' : 'api';
    if (cfg.fiscalnet.mode === 'file') {
      cfg.fiscalnet.bonuriDir = await ask('Folder Bonuri', d.bonuriDir);
      cfg.fiscalnet.raspunsDir = await ask('Folder Raspuns', d.raspunsDir);
    } else {
      cfg.fiscalnet.apiUrl = await ask('URL API FiscalNet', d.apiUrl);
    }
  } else {
    // config.json-ul de Plan 2 (fiscalnet.required=false): PC doar pentru
    // imprimanta de bucătărie, fără FiscalNet — nu întrebăm de transport.
    log('info', 'FiscalNet: nefolosit pe acest PC (doar imprimanta de bucătărie) — bonurile fiscale rămân pentru casa de marcat.');
  }
  // Imprimanta de bucătărie (tichete, mig 227) — opțională; implicit „da" când
  // config.json-ul din panou o cere (Planul 2).
  const wantKitchen = (await ask('Imprimantă de bucătărie pentru tichete? (da/nu)', d.kitchen ? 'da' : 'nu')).toLowerCase();
  const existingKitchen = existing.kitchen && typeof existing.kitchen === 'object' ? existing.kitchen : null;
  if (wantKitchen === 'da' || wantKitchen === 'yes' || wantKitchen === 'y') {
    cfg.kitchen = { ...(existingKitchen || {}), enabled: true };
    const kMode = (await ask('Transport tichete (tcp/file)', d.kitchenMode)).toLowerCase();
    cfg.kitchen.mode = kMode === 'file' ? 'file' : 'tcp';
    if (cfg.kitchen.mode === 'tcp') {
      cfg.kitchen.host = await ask('IP imprimantă termică (port 9100)', d.kitchenHost);
      cfg.kitchen.port = Number(await ask('Port', d.kitchenPort)) || 9100;
    } else {
      cfg.kitchen.dir = await ask('Folder tichete', d.kitchenDir);
    }
  } else if (existingKitchen) {
    cfg.kitchen = { ...existingKitchen, enabled: false };
  } else {
    delete cfg.kitchen;
  }
  if (rl) rl.close();

  fs.writeFileSync(target, JSON.stringify(cfg, null, 2) + '\n', { mode: 0o600 });
  log('info', `Config scris în ${target}.`);
  log('info', 'Verifică apoi cu: menuvia-bridge --check');
  log('info', 'Și pornește bridge-ul (installer-ul o face la final; altfel Start → „Pornește bridge-ul” sau repornește PC-ul).');
}

// `--check` (doctor): verifică config + Supabase + FiscalNet FĂRĂ să tipărească
// niciun bon. Util la instalare / diagnoză. Cod de ieșire ≠ 0 dacă ceva pică.
async function doctor() {
  const cfg = loadConfig();
  log('info', `1/3 Config valid · transport=${cfg.fiscalnet.mode}`);

  const dev = await validateDevice(cfg);
  log('info', `2/3 Supabase OK · ${dev.restaurant_name} (${dev.restaurant_id})`);

  if (!fiscalEnabled(cfg)) {
    // PC doar pentru imprimanta de bucătărie (config.json de Plan 2, C7a): fără
    // FiscalNet aici, verificarea lui ar pica mereu și `--check` ar ieși cu
    // eroare pe o instalare corectă. Nici bucla nu ridică bonuri (runCycle).
    log(
      'info',
      '3/3 FiscalNet sărit · PC doar pentru imprimanta de bucătărie (fiscalnet.required=false): bonurile fiscale rămân pentru casa de marcat',
    );
  } else if (cfg.fiscalnet.mode === 'api') {
    try {
      // GET (NU POST!) — nu trimite comenzi, deci nu tipărește; orice răspuns HTTP
      // (chiar și 405) dovedește că FiscalNet ascultă pe port.
      const res = await fetch(cfg.fiscalnet.apiUrl, { method: 'GET' });
      log('info', `3/3 FiscalNet reachable · HTTP ${res.status} la ${cfg.fiscalnet.apiUrl}`);
    } catch (err) {
      log('error', `3/3 FiscalNet UNREACHABLE la ${cfg.fiscalnet.apiUrl}`, err.message);
      process.exitCode = 1;
    }
  } else {
    const fsp = require('node:fs/promises');
    for (const [label, dir] of [
      ['Bonuri', cfg.fiscalnet.bonuriDir],
      ['Raspuns', cfg.fiscalnet.raspunsDir],
    ]) {
      try {
        await fsp.access(dir);
        log('info', `3/3 ${label} accesibil · ${dir}`);
      } catch {
        log('error', `3/3 ${label} INEXISTENT/inaccesibil · ${dir}`);
        process.exitCode = 1;
      }
    }
  }
  // Pas 4 (opțional): imprimanta de bucătărie, doar cu kitchen.enabled.
  if (cfg.kitchen.enabled) {
    if (cfg.kitchen.mode === 'tcp') {
      const netMod = require('node:net');
      await new Promise((resolve) => {
        const s = netMod.createConnection(
          { host: cfg.kitchen.host, port: cfg.kitchen.port },
          () => {
            log('info', `4/4 Imprimantă bucătărie reachable · ${cfg.kitchen.host}:${cfg.kitchen.port}`);
            s.destroy();
            resolve();
          },
        );
        s.setTimeout(cfg.kitchen.timeoutMs, () => {
          log('error', `4/4 Imprimantă bucătărie TIMEOUT · ${cfg.kitchen.host}:${cfg.kitchen.port}`);
          process.exitCode = 1;
          s.destroy();
          resolve();
        });
        s.on('error', (err) => {
          log('error', `4/4 Imprimantă bucătărie UNREACHABLE · ${cfg.kitchen.host}:${cfg.kitchen.port}`, err.message);
          process.exitCode = 1;
          resolve();
        });
      });
    } else {
      const fsp = require('node:fs/promises');
      try {
        await fsp.access(cfg.kitchen.dir);
        log('info', `4/4 Folder tichete accesibil · ${cfg.kitchen.dir}`);
      } catch {
        log('error', `4/4 Folder tichete INEXISTENT/inaccesibil · ${cfg.kitchen.dir}`);
        process.exitCode = 1;
      }
    }
  }
  if (!process.exitCode) log('info', 'Toate verificările au trecut ✓');
  // Verificarea NU pornește bucla, dar bridge_validate_device scrie
  // last_seen_at: panoul arată „● Online” ~3 minute și după ea. Dovada că
  // bridge-ul rulează e pastila de după acele minute (C7a).
  log(
    'info',
    'Verificarea nu pornește bridge-ul. Dacă nu rulează deja (fereastra Menuvia Bridge deschisă), pornește-l din Start → „Pornește bridge-ul” sau repornește PC-ul; în panou trebuie să rămână „● Online” și după 3 minute.',
  );
}

async function main() {
  const cfg = loadConfig();
  const dev = await validateDevice(cfg);
  log('info', `Conectat: ${dev.restaurant_name} (${dev.restaurant_id}) · transport=${cfg.fiscalnet.mode}`);
  if (!fiscalEnabled(cfg)) {
    // O singură dată, la pornire: pe acest PC bonurile fiscale NU se ridică.
    log(
      'info',
      'Bonuri fiscale: ignorate pe acest PC (fiscalnet.required=false — PC doar pentru imprimanta de bucătărie). ' +
        'Rămân în coadă pentru casa de marcat. Dacă FiscalNet e instalat aici: Start → „Configurare Menuvia Bridge” → FiscalNet „da”.',
    );
  }
  if (!fiscalEnabled(cfg) && !kitchenEnabled(cfg)) {
    log('warn', 'Nimic de tipărit pe acest PC: nici FiscalNet, nici imprimanta de bucătărie (kitchen.enabled) — rulează „Configurare Menuvia Bridge”.');
  }

  // Heartbeat periodic (best-effort, nu blochează bucla).
  const hb = setInterval(() => {
    rpc(cfg, 'bridge_heartbeat', { p_device_secret: cfg.deviceSecret }).catch((e) =>
      log('warn', 'Heartbeat eșuat', e.message)
    );
  }, cfg.heartbeatMs);
  if (typeof hb.unref === 'function') hb.unref();

  let running = true;
  const stop = () => {
    if (running) log('info', 'Oprire cerută — închid după ciclul curent…');
    running = false;
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);

  while (running) {
    try {
      // Bonuri fiscale (doar cu FiscalNet pe PC) + tichete de bucătărie (doar
      // cu kitchen.enabled). Pauza dintre cicluri e în runCycle.
      await runCycle(cfg);
    } catch (err) {
      log('error', 'Ciclu eșuat', err.message);
      await sleep(cfg.pollIntervalMs);
    }
  }

  clearInterval(hb);
  log('info', 'Bridge oprit curat');
}

// Scurtătura „Verificare conexiune (check)" din meniul Start deschide o consolă
// NOUĂ, care se închidea în clipa în care `--check` ieșea: patronul nu vedea nici
// rezultatul, nici „pornește bridge-ul" de la final, iar singurul semn rămânea
// pastila din panou — aprinsă chiar de verificare (bridge_validate_device scrie
// last_seen_at), deci FALSĂ (C7a). Cu o consolă reală (TTY pe intrare ȘI pe
// ieșire) așteptăm Enter; fără TTY (teste, pipe, fumul din bridge-release.yml,
// autostart-ul) ieșim imediat — altfel s-ar agăța așteptând o tastă.
async function pauseIfInteractive(input = process.stdin, output = process.stdout) {
  if (!input || !input.isTTY || !output || !output.isTTY) return false;
  const rl = require('node:readline/promises').createInterface({ input, output });
  try {
    await rl.question('Apasă Enter ca să închizi fereastra.');
  } finally {
    rl.close();
  }
  return true;
}

if (require.main === module) {
  const argv = process.argv;
  const entry = argv.includes('--setup') ? setup : argv.includes('--check') ? doctor : main;
  entry()
    .catch((err) => {
      log('error', 'Bridge a crăpat', err.message);
      process.exitCode = 1;
    })
    // Doar verificarea așteaptă: un eșec (cheie respinsă, config invalid) e
    // exact cazul în care textul trebuie citit. Bucla și wizardul ies ca înainte.
    .then(() => (entry === doctor ? pauseIfInteractive().catch(() => false) : false))
    .then(() => {
      if (process.exitCode) process.exit(process.exitCode);
    });
}

module.exports = { processOnce, processKitchenOnce, runCycle, validateDevice, doctor, setup, pauseIfInteractive };

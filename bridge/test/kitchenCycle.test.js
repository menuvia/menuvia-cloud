'use strict';

// KQ1–KQ4 — bucla de TICHETE nu bate RPC-urile fără pauză când nimic nu se
// poate revendica (recenzia pe #401, mig 333).
//
// Din mig 333, `bridge_claim_ticket` refuză un tichet cât un tichet MAI VECHI al
// aceleiași comenzi e încă deschis (`{claimed:false, reason:'earlier_ticket_open'}`)
// — tichetul rămâne `pending`. Dacă processKitchenOnce ar întoarce
// pending.length, bucla principală (`n === 0` → sleep) n-ar mai dormi deloc cât
// timp tichetul vechi e deschis.
//
// Mutația care face KQ1/KQ2/KQ3 să pice: `return pending.length;` în loc de
// `return claimedCount;` în processKitchenOnce (n devine 1 și runCycle nu mai
// doarme). Control pozitiv: KQ4 — un tichet revendicabil se tipărește, se
// confirmă, n = 1 și ciclul NU doarme (altfel KQ1–KQ3 ar trece și cu bucla
// ruptă de tot, sau cu un ciclu care doarme mereu).

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createMockSupabase } = require('./helpers/mock-supabase');
const { processKitchenOnce, runCycle } = require('../menuvia-bridge');

async function listen(server) {
  await new Promise((resolve) => server.listen(0, resolve));
  return server.address().port;
}

function makeCfg(supaPort, dir) {
  return {
    supabaseUrl: `http://localhost:${supaPort}`,
    supabaseAnonKey: 'anon-test',
    deviceSecret: 'device-secret-abcdef123456',
    batchLimit: 5,
    pollIntervalMs: 10,
    heartbeatMs: 100000,
    fiscalnet: { mode: 'api', apiUrl: 'http://localhost:1/api/receipt', timeoutMs: 100, pollResponseMs: 10, encoding: 'utf8' },
    kitchen: { enabled: true, mode: 'file', dir, transliterate: true, timeoutMs: 1000 },
  };
}

const TICKET = { id: 'kt-mod', order_id: 'o-1', payload: 'MODIFICARE · MASA: 2\n+1x Ciorba' };

async function withMock(opts, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kq-'));
  const { server, state } = createMockSupabase(opts);
  const port = await listen(server);
  try {
    await fn(makeCfg(port, dir), state, dir);
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const HELD = { claimed: false, reason: 'earlier_ticket_open' };

test('KQ1: tichet ținut în spatele unuia mai vechi → 0 procesate, nimic tipărit/confirmat', async () => {
  await withMock({ pendingTickets: [TICKET], ticketClaimRefusals: { 'kt-mod': HELD } }, async (cfg, state, dir) => {
    const n = await processKitchenOnce(cfg);
    assert.strictEqual(n, 0);
    assert.strictEqual(state.ticketConfirms.length, 0);
    assert.deepStrictEqual(fs.readdirSync(dir), []);
  });
});

test('KQ2: ciclul principal DOARME când singurul tichet pending nu se poate revendica', async () => {
  await withMock({ pendingTickets: [TICKET], ticketClaimRefusals: { 'kt-mod': HELD } }, async (cfg) => {
    const sleeps = [];
    const n = await runCycle(cfg, async (ms) => {
      sleeps.push(ms);
    });
    assert.strictEqual(n, 0);
    assert.deepStrictEqual(sleeps, [cfg.pollIntervalMs]);
  });
});

test('KQ3: cursă pierdută (fără reason) → tot 0 și ciclul doarme', async () => {
  await withMock({ pendingTickets: [TICKET], ticketClaimRefusals: { 'kt-mod': { claimed: false } } }, async (cfg) => {
    const sleeps = [];
    const n = await runCycle(cfg, async (ms) => {
      sleeps.push(ms);
    });
    assert.strictEqual(n, 0);
    assert.strictEqual(sleeps.length, 1);
  });
});

test('KQ4 (control pozitiv): tichet revendicabil → tipărit, confirmat, n=1, fără somn', async () => {
  await withMock({ pendingTickets: [TICKET] }, async (cfg, state, dir) => {
    const sleeps = [];
    const n = await runCycle(cfg, async (ms) => {
      sleeps.push(ms);
    });
    assert.strictEqual(n, 1);
    assert.strictEqual(sleeps.length, 0);
    assert.strictEqual(state.ticketConfirms.length, 1);
    assert.strictEqual(state.ticketConfirms[0].p_ticket_id, 'kt-mod');
    assert.strictEqual(state.ticketConfirms[0].p_success, true);
    assert.deepStrictEqual(fs.readdirSync(dir), ['kt-mod.txt']);
  });
});

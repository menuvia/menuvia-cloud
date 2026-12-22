'use strict';

// Teste de fum pentru transportul FiscalNet, rulate contra mock-ului (fără hardware).
// Rulare:  node --test test/     (din folderul bridge/)
// Rulează și în CI (jobul „Bridge tests" din test.yml, adăugat la auditul aug 2026).

const test = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const fs = require('node:fs/promises');
const path = require('node:path');
const http = require('node:http');

const { createServer } = require('../mock-fiscalnet');
const { sendReceipt, parseFiscalNetResponse, fitToEncoding, AMBIGUOUS_PREFIX } = require('../lib/fiscalnet');

function apiCfg(port) {
  return {
    fiscalnet: {
      mode: 'api',
      apiUrl: `http://localhost:${port}/api/receipt`,
      timeoutMs: 4000,
      pollResponseMs: 100,
      encoding: 'utf8',
    },
  };
}

// Răspunsul se publică ATOMIC (tmp → rename), ca driver-ul real: altfel
// cititorul care face poll poate prinde fișierul gol sau pe jumătate
// (recenziile CodeRabbit pe #341 și #440). Numele temporar nu e `<id>.txt`,
// deci bridge-ul nu-l vede până la rename.
async function publishResponse(raspunsDir, id, content) {
  const tmp = path.join(raspunsDir, `.${id}.txt.tmp`);
  await fs.writeFile(tmp, content);
  await fs.rename(tmp, path.join(raspunsDir, `${id}.txt`));
}

async function withServer(fn) {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;
  try {
    await fn(port);
  } finally {
    server.close();
  }
}

test('API: bon reușit → success + NRBON', async () => {
  await withServer(async (port) => {
    const res = await sendReceipt(apiCfg(port), {
      id: 'r1',
      payload: 'S^Cafea^800^1000^buc^1^1\nST^\nP^1^800',
    });
    assert.strictEqual(res.success, true);
    assert.ok(res.bonNumber, 'trebuie să avem un număr de bon');
    assert.strictEqual(res.errorCode, null);
  });
});

test('API: hârtie terminată → error PAPER_OUT', async () => {
  await withServer(async (port) => {
    const res = await sendReceipt(apiCfg(port), {
      id: 'r2',
      payload: 'S^X^100^1000^buc^1^1\nFAIL_PAPER\nP^1^100',
    });
    assert.strictEqual(res.success, false);
    assert.strictEqual(res.errorCode, 'PAPER_OUT');
    assert.match(res.errorInfo, /Hârtia/);
  });
});

test('API: casă offline (fără răspuns) → timeout, nu success', async () => {
  await withServer(async (port) => {
    const cfg = apiCfg(port);
    cfg.fiscalnet.timeoutMs = 600; // scurt, ca testul să nu aștepte mult
    const res = await sendReceipt(cfg, { id: 'r3', payload: 'S^X^100^1000^buc^1^1\nFAIL_OFFLINE\nP^1^100' });
    assert.strictEqual(res.success, false);
    assert.strictEqual(res.errorCode, 'API_UNREACHABLE');
  });
});

test('API: server picat → API_UNREACHABLE (nu marchează success)', async () => {
  // Port 1 e privilegiat/închis — conexiunea eșuează imediat.
  const res = await sendReceipt(apiCfg(1), { id: 'r4', payload: 'S^X^100^1000^buc^1^1' });
  assert.strictEqual(res.success, false);
  assert.strictEqual(res.errorCode, 'API_UNREACHABLE');
});

test('payload gol → EMPTY_PAYLOAD (fără trimitere)', async () => {
  const res = await sendReceipt(apiCfg(65400), { id: 'r5', payload: '   \n  ' });
  assert.strictEqual(res.success, false);
  assert.strictEqual(res.errorCode, 'EMPTY_PAYLOAD');
});

test('File: scrie Bonuri/<id>.txt + citește Raspuns/<id>.txt', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'fnbridge-'));
  const bonuriDir = path.join(dir, 'Bonuri');
  const raspunsDir = path.join(dir, 'Raspuns');
  await fs.mkdir(bonuriDir);
  await fs.mkdir(raspunsDir);

  const cfg = {
    fiscalnet: { mode: 'file', bonuriDir, raspunsDir, encoding: 'utf8', timeoutMs: 3000, pollResponseMs: 50 },
  };
  const id = 'file-bon-1';

  const pending = sendReceipt(cfg, { id, payload: 'S^X^100^1000^buc^1^1\nP^1^100' });
  // Simulează FiscalNet: după ce apare bonul, scrie răspunsul de succes.
  const nudge = setTimeout(() => {
    publishResponse(raspunsDir, id, 'BONOK=1\nNRBON=777').catch(() => {});
  }, 150);

  const res = await pending;
  clearTimeout(nudge);
  assert.strictEqual(res.success, true);
  assert.strictEqual(res.bonNumber, '777');

  // Bonul a fost scris cu conținutul corect (CRLF).
  const written = await fs.readFile(path.join(bonuriDir, `${id}.txt`), 'utf8');
  assert.match(written, /S\^X\^100\^1000\^buc\^1\^1\r\n/);

  await fs.rm(dir, { recursive: true, force: true });
});

test('File: răspuns GOL (fișier creat, conținut încă nescris) nu e consumat — se așteaptă conținutul', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'fnbridge-'));
  const bonuriDir = path.join(dir, 'Bonuri');
  const raspunsDir = path.join(dir, 'Raspuns');
  await fs.mkdir(bonuriDir);
  await fs.mkdir(raspunsDir);
  const cfg = {
    fiscalnet: { mode: 'file', bonuriDir, raspunsDir, encoding: 'utf8', timeoutMs: 3000, pollResponseMs: 20 },
  };
  const id = 'file-bon-gol';
  const respPath = path.join(raspunsDir, `${id}.txt`);

  // Fișierul de răspuns există, dar e GOL (scriitor ne-atomic, între create și write).
  await fs.writeFile(respPath, '');
  const pending = sendReceipt(cfg, { id, payload: 'S^X^100^1000^buc^1^1\nP^1^100' });
  // Mai multe poll-uri văd fișierul gol; abia apoi apare conținutul.
  const fill = setTimeout(() => {
    publishResponse(raspunsDir, id, 'BONOK=1\nNRBON=778').catch(() => {});
  }, 150);

  const res = await pending;
  clearTimeout(fill);
  // Pe codul vechi: EMPTY_RESPONSE (eșec clar, fără marker) și fișierul șters.
  assert.strictEqual(res.success, true);
  assert.strictEqual(res.bonNumber, '778');

  await fs.rm(dir, { recursive: true, force: true });
});

test('File: răspuns care rămâne GOL până la termen → RESPONSE_TIMEOUT ambiguu, nu EMPTY_RESPONSE', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'fnbridge-'));
  const bonuriDir = path.join(dir, 'Bonuri');
  const raspunsDir = path.join(dir, 'Raspuns');
  await fs.mkdir(bonuriDir);
  await fs.mkdir(raspunsDir);
  const cfg = {
    fiscalnet: { mode: 'file', bonuriDir, raspunsDir, encoding: 'utf8', timeoutMs: 200, pollResponseMs: 20 },
  };
  const id = 'file-bon-gol-mereu';
  await fs.writeFile(path.join(raspunsDir, `${id}.txt`), '  \n');

  const res = await sendReceipt(cfg, { id, payload: 'S^X^100^1000^buc^1^1\nP^1^100' });
  assert.strictEqual(res.success, false);
  assert.strictEqual(res.errorCode, 'RESPONSE_TIMEOUT');
  assert.ok(String(res.errorInfo).startsWith(AMBIGUOUS_PREFIX), 'eșecul trebuie marcat POSIBIL DUPLICAT');

  await fs.rm(dir, { recursive: true, force: true });
});

test('File: ștergerea răspunsului eșuează o dată → se reîncearcă, nu iese excepție ne-marcată', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'fnbridge-'));
  const bonuriDir = path.join(dir, 'Bonuri');
  const raspunsDir = path.join(dir, 'Raspuns');
  await fs.mkdir(bonuriDir);
  await fs.mkdir(raspunsDir);
  const cfg = {
    fiscalnet: { mode: 'file', bonuriDir, raspunsDir, encoding: 'utf8', timeoutMs: 3000, pollResponseMs: 20 },
  };
  const id = 'file-bon-rm-o-data';
  const respPath = path.join(raspunsDir, `${id}.txt`);
  await fs.writeFile(respPath, 'BONOK=1\nNRBON=779');

  const realRm = fs.rm;
  let fails = 1;
  fs.rm = async (p, opts) => {
    if (p === respPath && fails > 0) {
      fails -= 1;
      throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
    }
    return realRm(p, opts);
  };
  try {
    const res = await sendReceipt(cfg, { id, payload: 'S^X^100^1000^buc^1^1\nP^1^100' });
    assert.strictEqual(res.success, true);
    assert.strictEqual(res.bonNumber, '779');
    assert.strictEqual(fails, 0, 'prima ștergere trebuia să fi eșuat');
  } finally {
    fs.rm = realRm;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('File: ștergerea răspunsului eșuează mereu → RESPONSE_TIMEOUT ambiguu, nu excepție', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'fnbridge-'));
  const bonuriDir = path.join(dir, 'Bonuri');
  const raspunsDir = path.join(dir, 'Raspuns');
  await fs.mkdir(bonuriDir);
  await fs.mkdir(raspunsDir);
  const cfg = {
    fiscalnet: { mode: 'file', bonuriDir, raspunsDir, encoding: 'utf8', timeoutMs: 200, pollResponseMs: 20 },
  };
  const id = 'file-bon-rm-mereu';
  const respPath = path.join(raspunsDir, `${id}.txt`);
  await fs.writeFile(respPath, 'BONOK=1\nNRBON=780');

  const realRm = fs.rm;
  fs.rm = async (p, opts) => {
    if (p === respPath) throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
    return realRm(p, opts);
  };
  try {
    const res = await sendReceipt(cfg, { id, payload: 'S^X^100^1000^buc^1^1\nP^1^100' });
    assert.strictEqual(res.success, false);
    assert.strictEqual(res.errorCode, 'RESPONSE_TIMEOUT');
    assert.ok(String(res.errorInfo).startsWith(AMBIGUOUS_PREFIX), 'eșecul trebuie marcat POSIBIL DUPLICAT');
  } finally {
    fs.rm = realRm;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('API: trimite Idempotency-Key = receipt.id (anti bon dublu la retry)', async () => {
  let capturedKey = null;
  const server = http.createServer((req, res) => {
    capturedKey = req.headers['idempotency-key'];
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ BONOK: 1, NRBON: 55 }));
    });
  });
  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;
  try {
    const res = await sendReceipt(apiCfg(port), { id: 'receipt-abc-123', payload: 'S^X^100^1000^buc^1^1' });
    assert.strictEqual(res.success, true);
    assert.strictEqual(capturedKey, 'receipt-abc-123', 'header-ul Idempotency-Key trebuie să fie receipt.id');
  } finally {
    server.close();
  }
});

// ── Clasificarea AMBIGUĂ (audit aug 2026, oglinda politicii Oblio mig 218) ──
// Un eșec DUPĂ ce cererea a putut ajunge la casă = posibil bon deja tipărit;
// retry-ul orb ar emite bon fiscal DUBLU. Marker-ul din errorInfo e contractul
// cu BridgeTab (cere confirmare umană la retrimitere).

test('AMBIGUU: timeout după trimiterea POST-ului → marker POSIBIL DUPLICAT', async () => {
  await withServer(async (port) => {
    const cfg = apiCfg(port);
    cfg.fiscalnet.timeoutMs = 600;
    // FAIL_OFFLINE: mock-ul primește cererea dar nu răspunde niciodată —
    // exact cazul „POST ajuns, confirmare pierdută".
    const res = await sendReceipt(cfg, { id: 'amb1', payload: 'S^X^100^1000^buc^1^1\nFAIL_OFFLINE\nP^1^100' });
    assert.strictEqual(res.success, false);
    assert.strictEqual(res.ambiguous, true);
    assert.ok(res.errorInfo.startsWith(AMBIGUOUS_PREFIX), 'errorInfo trebuie să poarte marker-ul');
  });
});

test('SIGUR: conexiune refuzată (pre-connect) → FĂRĂ marker, retry sigur', async () => {
  // Port REAL închis (bind + close) → ECONNREFUSED autentic în err.cause.code.
  // (Port 1 nu e bun aici: undici îl respinge ca „bad port" fără să conecteze.)
  const net = require('node:net');
  const srv = net.createServer();
  await new Promise((resolve) => srv.listen(0, resolve));
  const port = srv.address().port;
  await new Promise((resolve) => srv.close(resolve));

  const res = await sendReceipt(apiCfg(port), { id: 'amb2', payload: 'S^X^100^1000^buc^1^1' });
  assert.strictEqual(res.success, false);
  assert.strictEqual(res.ambiguous, false);
  assert.ok(!String(res.errorInfo || '').includes('POSIBIL DUPLICAT'), 'refuzul de conexiune nu e ambiguu');
});

test('AMBIGUU (file): bonul predat driver-ului, fără răspuns → marker', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'fnbridge-amb-'));
  const bonuriDir = path.join(dir, 'Bonuri');
  const raspunsDir = path.join(dir, 'Raspuns');
  await fs.mkdir(bonuriDir);
  await fs.mkdir(raspunsDir);
  const cfg = {
    fiscalnet: { mode: 'file', bonuriDir, raspunsDir, encoding: 'utf8', timeoutMs: 400, pollResponseMs: 50 },
  };
  // Nimeni nu scrie răspunsul → RESPONSE_TIMEOUT, dar fișierul bonului EXISTĂ
  // deja în Bonuri/ (driver-ul poate să-l fi tipărit).
  const res = await sendReceipt(cfg, { id: 'amb3', payload: 'S^X^100^1000^buc^1^1\nP^1^100' });
  assert.strictEqual(res.success, false);
  assert.strictEqual(res.errorCode, 'RESPONSE_TIMEOUT');
  assert.strictEqual(res.ambiguous, true);
  assert.ok(res.errorInfo.startsWith(AMBIGUOUS_PREFIX));
  await fs.rm(dir, { recursive: true, force: true });
});

test('parse: răspuns text BONOK=0 mapează codul de eroare', () => {
  const res = parseFiscalNetResponse('BONOK=0\nERRCODE=CASA_OFFLINE\nERRINFO=Cablu deconectat');
  assert.strictEqual(res.success, false);
  assert.strictEqual(res.errorCode, 'CASA_OFFLINE');
});

test('parse: răspuns JSON cu chei alternative (receiptNumber)', () => {
  const res = parseFiscalNetResponse(JSON.stringify({ success: true, receiptNumber: 4242 }));
  assert.strictEqual(res.success, true);
  assert.strictEqual(res.bonNumber, '4242');
});

// ── FE1–FE4: fișierul de bon pe latin1/ascii nu trunchiază la octetul de jos ──
// `fs.writeFile(..., {encoding:'latin1'})` păstra din fiecare caracter doar
// octetul de jos: „Ş” (U+015E) → `^` (separator de câmp în plus), „Ċ” (U+010A)
// → rând nou (o comandă P^ injectată). Mutația care pică: `fitToEncoding`
// scos din sendViaFile → FE1 și FE2; fără garda C1 → FE4; fără ramura utf8
// neatinsă → FE3.
async function writeViaFile(encoding, payload) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'fnenc-'));
  const bonuriDir = path.join(dir, 'Bonuri');
  const raspunsDir = path.join(dir, 'Raspuns');
  await fs.mkdir(bonuriDir);
  await fs.mkdir(raspunsDir);
  const cfg = {
    fiscalnet: { mode: 'file', bonuriDir, raspunsDir, encoding, timeoutMs: 3000, pollResponseMs: 20 },
  };
  const id = `enc-${encoding}`;
  const pending = sendReceipt(cfg, { id, payload });
  const nudge = setTimeout(() => {
    publishResponse(raspunsDir, id, 'BONOK=1\nNRBON=1').catch(() => {});
  }, 80);
  const res = await pending;
  clearTimeout(nudge);
  const bytes = await fs.readFile(path.join(bonuriDir, `${id}.txt`));
  await fs.rm(dir, { recursive: true, force: true });
  return { res, bytes };
}

test('FE1 latin1: „Ş” din numele produsului nu devine separator `^`', async () => {
  const { res, bytes } = await writeViaFile('latin1', 'S^Ciorbă Şef^100^1000^buc^1^1\nP^1^100');
  assert.strictEqual(res.success, true);
  const text = bytes.toString('latin1');
  assert.strictEqual(text, 'S^Ciorba Sef^100^1000^buc^1^1\r\nP^1^100\r\n');
  // Control: același număr de câmpuri ca în payload.
  assert.strictEqual(text.split('\r\n')[0].split('^').length, 7);
});

test('FE2 latin1: „Ċ” nu injectează o linie nouă (o comandă P^ în plus)', async () => {
  const { bytes } = await writeViaFile('latin1', 'S^ApaĊP^1^100^buc^1^1\nP^1^100');
  const lines = bytes.toString('latin1').split('\r\n').filter(Boolean);
  assert.deepStrictEqual(lines, ['S^ApaCP^1^100^buc^1^1', 'P^1^100']);
  for (const b of bytes) assert.ok(b === 0x0d || b === 0x0a || b >= 0x20, `octet 0x${b.toString(16)}`);
});

test('FE2b ascii: fișierul de bon e plierea ASCII, cap-coadă prin sendReceipt', async () => {
  const { res, bytes } = await writeViaFile('ascii', 'S^Café ŞĊ^100^1000^buc^1^1\nP^1^100');
  assert.strictEqual(res.success, true);
  assert.strictEqual(bytes.toString('ascii'), 'S^Cafe SC^100^1000^buc^1^1\r\nP^1^100\r\n');
  for (const b of bytes) assert.ok(b <= 0x7f, `octet non-ASCII 0x${b.toString(16)}`);
});

test('FE3 utf8 rămâne fără pierdere (diacriticele trec neatinse)', async () => {
  const { bytes } = await writeViaFile('utf8', 'S^Ciorbă Şef^100^1000^buc^1^1\nP^1^100');
  assert.strictEqual(bytes.toString('utf8'), 'S^Ciorbă Şef^100^1000^buc^1^1\r\nP^1^100\r\n');
});

test('FE4 fitToEncoding: latin1 păstrează é, ascii îl pliază, C1 și restul devin `?`', () => {
  assert.strictEqual(fitToEncoding('Café ș ă', 'latin1'), 'Café s a');
  assert.strictEqual(fitToEncoding('Café ș ă', 'ascii'), 'Cafe s a');
  assert.strictEqual(fitToEncoding('a\u0085b \u20ac \u2260', 'latin1'), 'a?b ? ?');
  assert.strictEqual(fitToEncoding('Ciorbă', 'utf16le'), 'Ciorbă');
});

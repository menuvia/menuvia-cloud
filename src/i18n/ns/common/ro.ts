// Namespace `common` — acțiuni și erori comune tuturor ecranelor personalului.
// SURSA DE ADEVĂR: en/fr/de au tipul `Translation<typeof ro>`.
// Erorile `err_*` sunt EXACT textele din `lib/userMessages.ts` (testul SE5):
// în română `describeStaffError` = `toUserMessage`, deci nu au voie să difere.
const ro = {
  save: 'Salvează',
  cancel: 'Anulează',
  close: 'Închide',
  retry: 'Reîncearcă',
  delete: 'Șterge',
  edit: 'Editează',
  back: 'Înapoi',
  loading: 'Se încarcă…',
  // Marcajul de pe cardurile ale căror comutatoare scriu imediat (sharedUI, lotul R2).
  autoSaveHint: '· se salvează automat',
  err_generic: 'Acțiunea nu a putut fi finalizată. Reîncearcă.',
  err_network: 'Fără conexiune. Verifică internetul și reîncearcă.',
  err_permission: 'Nu ai drepturi pentru această acțiune.',
  err_not_found: 'Elementul nu mai există sau nu ai acces la el.',
  err_duplicate: 'Există deja un element cu aceste date.',
  err_forbidden: 'Acțiune nepermisă pentru rolul tău.',
  // Vârsta unei comenzi (`elapsedT`, src/i18n/elapsed.ts) — în română EXACT
  // textele de dinainte ale lui `elapsed()` (șters în L4c): „30s”, „5m”, „1h 30m”.
  elapsed_s: '{n}s',
  elapsed_m: '{n}m',
  elapsed_hm: '{h}h {m}m',
  // ── „Ieși din cont” (SignOutButton — Panou, Ospătar, Bucătărie; lotul L4c) ──
  signOut: 'Ieși din cont',
  signOut_busy: 'Se iese…',
  signOut_confirmTitle: 'Ieși din cont?',
  signOut_confirmDesc: 'Pe acest dispozitiv va trebui să te autentifici din nou.',
  signOut_failed: 'Nu am putut ieși din cont. Reîncearcă.',
  // ── Comutatorul de limbă (UiLanguageCard în Setări + varianta compactă
  //    UiLanguageSelect din antetul Ospătarului/Bucătăriei, lotul L4c; mutate
  //    din `dashboard` ca Ospătarul și Bucătăria să nu încarce panoul) ──
  lang_title: 'Limba interfeței',
  lang_saving: 'Se salvează…',
  lang_saveFailed: 'Limba nu s-a putut salva. Reîncearcă.',
  // PGRST204 / 42703: coloana `profiles.ui_language` (mig 323) lipsește —
  // clientul a ajuns înaintea migrației.
  lang_columnMissing:
    'Limba nu se poate salva încă în cont: serverul nu are ultima actualizare. Panoul rămâne în limba de acum.',
  // Varianta SCURTĂ a aceluiași refuz pentru comutatorul compact din antetul
  // Ospătarului/Bucătăriei: acolo nu e niciun panou, iar sub select e loc puțin.
  lang_columnMissingShort: 'Limba nu se poate salva încă: serverul nu are ultima actualizare.',
  // Bannerul „casa nu e conectată” (BridgeOfflineBanner, pe Acasă și la
  // Ospătar — precondiția B8 a activării): o alertă OPERAȚIONALĂ, nu un
  // document fiscal, deci se traduce; fila spre care trimite rămâne în română.
  bridgeOff_titleDown: 'Fiscalizare activă, casa nu e conectată',
  bridgeOff_titleNone: 'Fiscalizare activă, nicio casă înregistrată',
  bridgeOff_detailDown:
    'Bridge-ul nu a mai răspuns de câteva minute. Comenzile se încasează normal, dar NU se emite niciun bon fiscal până revine.',
  bridgeOff_detailNone:
    'Planul include bon fiscal, dar nu există niciun dispozitiv bridge înregistrat. Până îl conectezi, comenzile plătite rămân fără bon.',
  bridgeOff_open: 'Deschide Casa de marcat',
  // Fiecare limbă în limba EI, identic în toate cele patru fișiere.
  lang_name_ro: 'Română',
  lang_name_en: 'English',
  lang_name_fr: 'Français',
  lang_name_de: 'Deutsch',
  // ── NUMELE STĂRILOR — SURSA UNICĂ (lotul C2f). Aceeași stare are același
  //    nume pe ORICE ecran de personal (Ospătar, Bucătărie, Stadiu mese, harta
  //    sălii, Rezervări). Se citesc DOAR prin `lib/statusLabels.ts`; clichetul
  //    NR1–NR4 (`tests/functions/status-labels-ratchet.test.js`) pică pe o
  //    etichetă de stare definită în alt namespace sau într-o hartă din cod. ──
  // Comanda (enum `order_status`). „În pregătire” = coloana Bucătăriei și
  // butonul „Marchează în pregătire”; cardul ospătarului spunea „În preparare”.
  status_order_new: 'Nou',
  status_order_confirmed: 'Confirmat',
  status_order_preparing: 'În pregătire',
  status_order_ready: 'Gata de servit',
  status_order_served: 'Servit',
  status_order_paid: 'Plătit',
  status_order_cancelled: 'Anulat',
  status_order_closed: 'Închis',
  // Masa (harta sălii + „Stadiu mese”). „Cheamă ospătar” pe ambele ecrane
  // (harta spunea doar „Cheamă”). „De servit” = masa are o comandă gata.
  status_table_free: 'Liberă',
  status_table_occupied: 'Ocupată',
  status_table_calling: 'Cheamă ospătar',
  status_table_reserved: 'Rezervată',
  status_table_ready: 'De servit',
  status_table_bill: 'Cere nota',
  // Rezervarea (enum `reservation_status`, cu `expired` din mig 289 — distinctă
  // de „Anulată” și de „No-show”, decizia D1).
  status_resv_pending: 'În așteptare',
  status_resv_confirmed: 'Confirmată',
  status_resv_seated: 'La masă',
  status_resv_completed: 'Finalizată',
  status_resv_cancelled: 'Anulată',
  status_resv_no_show: 'No-show',
  status_resv_expired: 'Expirată',
  // Vizita fondatorului pe ecranul ospătarului și în fila Rezervări (mig 339).
  resv_readOnly: 'În modul fondator, rezervările sunt doar pentru citire.',
  items_count: { one: '{n} produs', few: '{n} produse', other: '{n} de produse' },
}

export default ro

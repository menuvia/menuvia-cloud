// Namespace `kitchen` — ecranul Bucătăriei (KitchenPage, lotul L4c): antetul
// (înapoi la panou, titlul, „Epuizate”, notificările, starea conexiunii),
// bannerele (notificări, sunet blocat, listă trunchiată, eroare de
// sincronizare), coloanele tabloului și cardul de comandă. SURSA DE ADEVĂR:
// en/fr/de au tipul `Translation<typeof ro>`. Româna e BYTE-identică cu
// textele de dinainte — inclusiv „Se conectează...” și „Se activează...” cu
// trei puncte (textele de dinainte, fiecare cum era).
// NU sunt aici (vin din `orders`, aceleași cuvinte ca la ospătar): „Fără
// masă” (`noTable`), „Pickup” (`card_srcPickup`), „Se salvează…” (`saving`),
// „Gata” (`step_ready`), „Anulează” (`card_cancel`, dialogul de anulare e
// același cu al ospătarului), nota de refuz și panoul „Epuizate”; vârsta
// comenzii vine din `common` (`elapsedT`).
// Numele meselor, produselor și restaurantului sunt date: intră ca `{x}`.
const ro = {
  // ── Antetul ──
  header_backTitle: 'Înapoi la panoul de administrare',
  header_back: 'Înapoi la panou',
  title: 'Bucătărie',
  titleWithName: 'Bucătărie — {name}',
  selectRestaurant: 'Selectează restaurantul',
  soldOutAria: 'Produse epuizate — marchează ce s-a terminat',
  soldOut: 'Epuizate',
  // Butonul de notificări: numele accesibil, titlul (tooltip) și eticheta
  // vizibilă („Blocate” se vede și pe touch — title-ul nu apare pe tabletă).
  push_onAria: 'Notificări active — dezactivează',
  push_blockedAria: 'Notificările sunt blocate din setările browserului',
  push_enable: 'Activează notificările pentru comenzi noi',
  push_onTitle: 'Notificări active — click pentru a dezactiva',
  push_blockedTitle: 'Notificările sunt blocate în browser',
  push_on: 'Activ',
  push_blocked: 'Blocate',
  push_off: 'Notificări',
  conn_connected: 'Conectat',
  conn_connecting: 'Se conectează...',
  conn_disconnected: 'Deconectat',

  // ── Bannerele ──
  pushBanner_text:
    'Activează notificările ca să primești alerte pentru comenzi noi, chiar și cu tab-ul închis.',
  pushBanner_enabling: 'Se activează...',
  pushBanner_enable: 'Activează →',
  sound_locked: 'Sunetul pentru comenzile noi e oprit de browser până atingi ecranul o dată.',
  sound_unlock: 'Pornește sunetul',
  // {limit} = STAFF_ORDERS_FETCH_LIMIT (o constantă, deci fără plural).
  list_truncated:
    'Se afișează doar cele mai noi {limit} comenzi active — finalizează comenzile vechi ca lista să fie completă.',
  // Urmat de detaliul tehnic al erorii, în paranteză (date, netradus).
  sync_error: 'Nu am putut sincroniza comenzile. Verifică conexiunea și reîncearcă.',
  sync_dismiss: 'Închide mesajul de eroare',

  // ── Coloanele tabloului: „Noi” (new+confirmed) aici; celelalte două poartă
  //    numele stării din `common.status_order_*` (sursa unică, lotul C2f) ──
  col_new: 'Comenzi noi',
  empty_title: 'Nicio comandă',
  empty_newHint: 'Comenzile prin QR vor apărea aici automat.',

  // ── Cardul de comandă ──
  src_qr: 'QR',
  src_waiter: 'Ospătar',
  // Lotul C3a: DOUĂ atingeri pe comandă — „Începe” (new/confirmed →
  // preparing; serverul acceptă start_preparing direct din `new`, ca la
  // ospătar în O7b) și „Gata”. Scurt deliberat: e un buton de tabletă.
  next_start: 'Începe',
  // Cardul din „Gata de servit”: vârsta se măsoară din `ready_at` (cât
  // așteaptă ospătarul), nu de la plasare. {age} = vârsta din `common`
  // („3m”, „1h 5m”).
  ready_since: 'Gata de {age}',
  // Rândul care strânge comenzile gata de mai mult de 10 minute (le ridică
  // ospătarul; bucătăria nu le poate scoate). Se deschide la atingere.
  ready_waiting: {
    one: '+{n} așteaptă ospătarul',
    few: '+{n} așteaptă ospătarul',
    other: '+{n} așteaptă ospătarul',
  },

  // ── Lotul C3b: ce s-a schimbat după ce comanda a ajuns în bucătărie ──
  // Insigna de pe card când produsele au fost editate (update_order_items);
  // rămâne până la „Am văzut”. Majuscule deliberat: se citește de la distanță.
  modified_badge: 'MODIFICAT',
  modified_hint: 'Produsele s-au schimbat după ce comanda a ajuns în bucătărie.',
  // Felul fiecărui rând din diferență (urmat de cantitate și produs).
  change_added: 'adăugat',
  change_removed: 'scos',
  change_qty: 'cantitate',
  modified_ack: 'Am văzut',
  modified_ackAria: 'Confirmă că ai văzut modificarea comenzii',
  // Cardul tăiat care rămâne câteva minute după anulare.
  cancelled_badge: 'ANULAT',
  cancelled_hint: 'Nu mai pregăti această comandă.',
  // {reason} = motivul scris la anulare (date, netradus).
  cancelled_reason: 'Motiv: {reason}',
  cancelled_ack: 'Am înțeles',
  cancelled_ackAria: 'Scoate comanda anulată de pe ecran',
}

export default ro

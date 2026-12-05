// Editorul de regulă Happy Hour (lotul C4a): dialog real, un singur „Creează”,
// prețuri cu virgulă, ordinea meniului. Textele în limbi sunt în
// HappyHourLang.test.tsx (HP0–HP6). Reducerea se aplică pe SERVER (mig 077);
// aici se verifică doar ce trimite editorul.
// (Prefixul HHM: verificat cu grep în src/, tests/, e2e/, supabase/, docs/ și
// CLAUDE.md, nefolosit înainte.)
//   HHM1 editorul e un dialog cu nume (`role="dialog"`, titlul „Regulă nouă”),
//        iar câmpurile au nume accesibile din etichetă (`<label htmlFor>`):
//        „Nume *”, „De la”, „Până la”, lista de categorii. Control pozitiv:
//        butonul „Creează regulă” e în dialog. Mutația care pică: overlay-ul
//        `div` de dinainte readus (fără rol) sau etichetele `<div style={lbl}>`.
//   HHM2 dublu-click pe „Creează regulă” cât cererea e în aer → regula se
//        creează O SINGURĂ dată, iar butonul arată „Se salvează…” dezactivat;
//        după un refuz butonul revine (control: a doua încercare pleacă).
//        Mutația care pică: garda `savingRef` / `disabled={saving}` scoasă.
//   HHM3 închiderea cu formularul modificat întreabă („Renunți la
//        modificări?”, „Rămân în editor”): refuzul lasă editorul deschis, ✕ +
//        acceptul îl închide; FĂRĂ modificări, „Anulează” închide direct, fără
//        întrebare (control). Mutația care pică: `confirmClose` scos de pe Modal
//        sau „Anulează” legat direct de `onClose`.
//   HHM4 valoarea și plafonul cu virgulă („12,5” / „7,5”) pleacă 12.5 / 7.5; un
//        plafon fără formă de număr („abc”) e o eroare, nu un plafon șters
//        tăcut (NaN → `null` în JSON). Mutația care pică: `type="number"` readus
//        (jsdom golește „12,5”) sau verificarea NaN a plafonului scoasă.
//   HHM5 categoriile se cer în ordinea MENIULUI (`display_order`), nu pe coloana
//        veche `position`. Mutația care pică: `.order('position')` readus.
//   HHM6 ștergerea trece prin confirm() (ui/confirm): refuzată → nimic șters;
//        acceptată → regula aleasă e ștearsă. Mutația care pică: ștergerea
//        fără confirmare.
// Recenzia lotului C4a:
//   HHM7 o valoare sau un plafon prea mare (309 cifre de 9 — `Infinity` pentru
//        `parseFloat`) e o eroare, nu o regulă trimisă: un plafon `Infinity`
//        pleca în JSON ca `null`, adică „fără plafon”. Control: „50” pe sumă
//        fixă pleacă. Mutația care pică: garda `Number.isSafeInteger` scoasă
//        din `parseDecimalCents` (editorul citește sumele direct în bani din
//        HHM26; garda `Number.isFinite` a lui `parseDecimalInput` o ține DC8).
//   HHM8 trecerea pe „Sumă fixă” șterge erorile care țin DOAR de procent
//        (plafon invalid, „Procent max 100”) — plafonul dispare, mesajul rămânea
//        lângă un câmp ascuns; o eroare care încă se aplică (numele gol) RĂMÂNE.
//        Mutația care pică: `setErr` scos din butonul „Sumă fixă”.
//   HHM9 cât cererea e în aer, formularul e blocat (o modificare tastată atunci
//        nu intra în cerere și se pierdea la succes) și la fel ÎNCHIDEREA:
//        „Anulează” (în formular), ✕, Escape și fundalul nu închid și nu
//        întreabă, chiar cu „Renunță” acceptat — altfel succesul cererii vechi
//        închidea un editor redeschis între timp, iar regula redeschisă pornea
//        de la valorile de dinainte de salvare (salvată, readucea reducerea
//        veche). După un refuz totul se deblochează cu ce s-a tastat. Controale:
//        fără cerere în aer, ACELAȘI Escape întreabă (deci ajunge la editor),
//        iar după succes editorul se închide. Mutațiile care pică:
//        `fieldset disabled={saving}` scos, sau `confirmDiscard` care lasă
//        închiderea cât se salvează (varianta cu `editorSeq` din a2e908a).
//   HHM10 o CREARE fără răspuns NU blochează panoul la nesfârșit și nici nu
//        lasă omul să ghicească: exact la HAPPY_HOUR_SAVE_TIMEOUT_MS cererea e
//        ANULATĂ (semnalul ei), editorul rămâne blocat pe „Se verifică…” cât
//        fila reîncarcă lista (cu semnal propriu, deci mărginită), iar când
//        lista arată rândul cu ID-UL SESIUNII, salvarea e confirmată — chiar cu
//        altă valoare decât cea trimisă (alt dispozitiv l-a modificat între
//        timp; un rând cu acest id nu poate fi decât al editorului, iar singura
//        încercare a scris valorile ei — cu încercări DIFERITE, conflict,
//        HHM33): editorul se închide, un toast spune că s-a salvat după ce
//        conexiunea și-a revenit, regula e în listă, fără o a doua creare.
//        Control: cu 1 ms înainte de termen totul e încă blocat, nimic
//        reîncărcat. Mutațiile care pică: fără `Promise.race` cu termenul
//        (blocaj), fără `ctrl.abort()`, verificarea scoasă (editorul rămânea
//        deschis peste o regulă salvată), toast-ul scos, sau confirmarea pe
//        VALORI în loc de id (`sameRuleFields`: „nu s-a salvat” despre o regulă
//        salvată; reîncercarea, respinsă cu 23505, o suprascria peste
//        modificarea celuilalt dispozitiv până la HHM32, iar de atunci dă un
//        conflict).
//   HHM11 reîncărcarea de verificare nu demontează editorul deschis pe o filă
//        FĂRĂ reguli: același dialog, aceeași ciornă, fără spinnerul filei, cât
//        ea e în aer și după ce arată că regula NU a ajuns (atunci: deblocat,
//        mesajul „nu s-a salvat”). Control: PRIMA încărcare chiar arată
//        spinnerul pe toată fila. Mutația care pică: `if (loading &&
//        rules.length === 0) return <InlineSpinner/>` readus.
//   HHM12 numele ciornei pe o regulă care EXISTA dinainte („Seara”) nu e o
//        confirmare — confirmă doar id-ul sesiunii: editorul rămâne deschis cu
//        „nu s-a salvat”, iar reîncercarea retrimite crearea DIRECT (nimic de
//        lămurit înainte), cu ACELAȘI id. Mutațiile care pică: potrivirea pe
//        nume (închidea editorul peste o regulă care nu s-a creat) sau un id nou
//        la fiecare încercare (o creare comisă după termen ar sta lângă
//        reîncercare — regula dublată, ambele reduc comenzile QR, mig 077).
//   HHM13 id-ul e al SESIUNII, nu al filei: o a doua regulă nouă, cu ACELAȘI
//        nume (numele nu sunt unice), primește alt id — un rând nou, nu o
//        modificare a primei. Control pozitiv: id-ul e un UUID (coloana e
//        `uuid`), iar prima regulă se creează normal. Mutația care pică: id-ul
//        generat o dată pe filă (al doilea editor primea 23505 pe id-ul primei
//        reguli — refuz, iar la reîncercare o SUPRASCRIA).
//   HHM14 când lista de verificare pică sau nu răspunde, editorul o SPUNE (nu
//        doar bannerul filei, ascuns sub overlay): „nu se știe dacă salvarea a
//        ajuns”, deblocat, cu ciorna; verificarea are termen propriu
//        (HAPPY_HOUR_VERIFY_TIMEOUT_MS, cererea ei anulată). Reîncercarea nu are
//        nevoie de listă: retrimite crearea DIRECT, cu ACELAȘI id, de câte ori e
//        nevoie. Controale: cu 1 ms înainte de termenul verificării, încă „Se
//        verifică…”; cu rețeaua revenită, crearea reușește. Mutațiile care pică:
//        verificarea fără termen (blocaj), mesajul doar pe banner, un id nou la
//        reîncercare.
//   HHM15 o MODIFICARE fără răspuns: dacă rândul reîncărcat are exact valorile
//        trimise, s-a salvat (editorul se închide, toast); dacă nu, editorul
//        rămâne deschis cu „modificarea nu s-a salvat” și ciorna. Mutațiile care
//        pică: confirmarea pe simpla prezență a rândului (a doua jumătate) sau
//        „nu s-a salvat” mereu (prima).
//   HHM16 schimbarea restaurantului pe ACEEAȘI instanță: încărcarea întârziată a
//        celui vechi nu mai scrie nimic — fila rămâne pe regulile noului
//        restaurant, fără spinner. Mutația care pică: garda de secvență din
//        `load` scoasă (spinner pe toată fila, pentru totdeauna).
//   HHM17 DashboardPage montează fila pe cheia restaurantului (`key={restaurant.id}`,
//        ca FloorPlanEditor; recenzia CodeRabbit pe #393), deci o schimbare de
//        locație o montează din nou. Control pozitiv: același tipar prinde
//        cheia lui FloorPlanEditor și NU prinde un element fără cheie. Mutația
//        care pică: cheia scoasă.
//   HHM18 cu lista refuzată la încărcare, o regulă NOUĂ pleacă direct: id-ul
//        sesiunii o face verificabilă fără o listă „de dinainte”, iar reușita ei
//        reîncarcă lista și șterge bannerul (control pozitiv: bannerul e acolo
//        înainte). Mutația care pică: poarta veche pe o listă „de încredere”
//        readusă (cât lista pica, nicio regulă nu se putea crea).
// A doua rundă de recenzie a lotului C4a:
//   HHM19 o CREARE căzută pe REȚEA (`TypeError: Load failed`, cod gol — fetch
//        respinge înainte de termen, după ce INSERT-ul s-a comis) e „fără
//        răspuns”, ca termenul: fila verifică lista (picată și ea → „nu se știe
//        dacă salvarea a ajuns”, nu „Fără conexiune”), iar reîncercarea
//        retrimite ACELAȘI id, primește 23505 și MODIFICĂ regula comisă — un
//        singur rând; modificarea pleacă peste versiunea citită ÎNTÂI din listă
//        (garda `updated_at`, HHM28), niciodată fără gardă, și doar fiindcă
//        rândul are încă valorile încercărilor (altfel conflict, HHM32).
//        Control pozitiv: un REFUZ al serverului (cod 42501) e un răspuns —
//        mesajul lui, nicio verificare. Mutația care pică: `catch`-ul care
//        trata ORICE eroare drept refuz (codul de dinainte de a815596: „Fără
//        conexiune” despre o salvare comisă, nicio verificare).
//   HHM20 reîncărcarea de verificare, cu editorul DESCHIS peste ea, nu golește
//        ce folosește editorul când o sub-cerere pică sau e anulată
//        (builder-ele supabase-js NU aruncă: `{ data: null, error }`): categoriile
//        rămân în listă și categoria aleasă rămâne aleasă, bannerul „ACTIVĂ
//        ACUM” rămâne, iar o verificare ABANDONATĂ la termenul ei nu mai scrie
//        nimic (nici regulile). Control pozitiv: o reîncărcare REUȘITĂ aduce
//        categoria și regula noi. Mutațiile care pică: `data ?? []` scris
//        necondiționat (prima jumătate: „— Selectează categorie —” singur, valoarea
//        pierdută), `.catch(() => [])` + `setActive` necondiționat (bannerul
//        dispare), garda `signal?.aborted` scoasă (regula „Prânz” apare după
//        abandon). (Fiecare verificare urmează unei încercări rămase fără
//        răspuns: reîncercarea nu mai reîncarcă lista înainte.)
//   HHM21 o MODIFICARE căzută pe rețea e și ea „fără răspuns”: rândul reîncărcat
//        cu valorile trimise = salvată (editorul se închide, toast); altfel
//        „modificarea nu s-a salvat”, iar la închiderea editorului lista se mai
//        reîncarcă o dată (cererea căzută poate fi comisă și după verificare).
//        Mutațiile care pică: eroarea de rețea tratată ca refuz (editorul rămâne
//        cu „Fără conexiune” peste o modificare salvată) sau `reloadOnCloseRef`
//        pus doar la termen (lista nereîncărcată la închidere).
// Recenzia adversarială a lui a815596 (creare confirmată după NUME → id
// generat în client, o dată pe sesiune):
//   HHM22 o regulă cu ACELAȘI nume creată de pe alt dispozitiv apare în lista de
//        verificare, dar id-ul sesiunii lipsește: editorul rămâne deschis, cu
//        ciorna și „nu s-a salvat”, iar reîncercarea retrimite INSERT-ul cu
//        ACELAȘI id și nu atinge regula celuilalt. Control pozitiv: când lista
//        arată rândul cu id-ul sesiunii, salvarea e confirmată (toast
//        `saved_late`). Mutațiile care pică: potrivirea pe nume (editorul se
//        închidea cu „Regula s-a salvat” peste o regulă nesalvată, iar ciorna
//        se pierdea) sau reîncercarea care devenea modificarea regulii găsite
//        (reducerea telefonului suprascrisă — se aplică pe comenzile QR, mig 077).
//   HHM23 INSERT-ul anulat în client e comis DUPĂ verificare: reîncercarea, cu
//        același id, e respinsă de cheia primară (23505) și devine modificarea
//        acelui id, cu ce e ACUM în formular — un singur rând, valorile noi,
//        peste versiunea pe care fila o citește întâi din listă (`stamp: null`
//        → reîncărcare → garda; recenzia adversarială a lui cdcb6dd), fiindcă
//        rândul are valorile primei încercări (unul schimbat pe alt dispozitiv
//        = conflict, HHM32). La fel 23505 pe cheia primară la PRIMA trimitere
//        a unei sesiuni (recenzia adversarială a lui e750907): id-ul e un UUID
//        proaspăt, deci rândul nu poate fi decât al ei — aceeași cerere livrată
//        de două ori de transport (Chromium retrimite o cerere fără răspuns
//        după un reset pe un socket refolosit), prima livrare comisă: editorul
//        se închide, un singur rând.
//        Control: 23505 pe ALTĂ constrângere unică (una adăugată mai târziu, ex.
//        pe nume) e un refuz — mesajul lui, editorul deschis, nicio modificare.
//        Mutațiile care pică: 23505 tratat ca refuz (editorul blocat: orice
//        reîncercare primea 23505, iar modificarea se pierdea), garda „doar la
//        retrimitere” readusă (refuzul „Există deja” peste o regulă salvată și
//        activă) sau 23505 recunoscut doar după cod (o cheie unică nouă ar fi
//        modificat un id care nu există, iar editorul se închidea pe „salvat”).
//   HHM24 eroarea PRIMEI încărcări rămâne pe banner cât o reîncărcare e în aer
//        și după ce verificarea unei creări e abandonată la termenul ei — și
//        după închiderea editorului, cu reîncărcarea de la închidere încă în aer
//        (altfel fila arăta „Nicio regulă încă” peste o listă care nu s-a
//        încărcat niciodată). Control pozitiv: o reîncărcare REUȘITĂ șterge
//        bannerul și aduce lista. Mutația care pică: `setErr(null)` la PORNIREA
//        lui `load` readus.
// Recenzia adversarială a lui e750907:
//   HHM25 o reîncercare cu valori SCHIMBATE, a cărei respingere pe cheia primară
//        se pierde pe drum: prima încercare (20%) s-a comis fără răspuns, iar
//        verificarea ei a picat; omul corectează la 30% și reîncearcă — INSERT-ul
//        e respins (23505), răspunsul se pierde și el, iar lista reîncărcată
//        arată rândul sesiunii cu valorile PRIMEI încercări. Nu e salvarea
//        acestei încercări: fila trimite imediat modificarea acelui id cu ce e
//        acum în formular (30%), iar editorul se închide pe confirmarea ei
//        obișnuită, fără toast-ul „s-a salvat după ce conexiunea și-a revenit”.
//        Control: HHM10 (o singură încercare, rândul modificat de alt dispozitiv
//        = salvat). Mutația care pică: confirmarea pe simpla prezență a id-ului
//        (codul lui e750907: editorul se închidea pe „Regula s-a salvat”, ciorna
//        se pierdea, iar în bază rămânea reducerea de 20%).
// Recenzia adversarială a lui b3121b8:
//   HHM26 sumele pleacă rotunjite ZECIMAL ca `numeric(10,2)`: „1,005” → 1.01,
//        plafonul „9,995” → 10 (cererea poartă ce păstrează baza). Altfel HHM25
//        se redeschidea pe o sumă cu trei zecimale: prima încercare (1,005,
//        toate produsele) se comite fără răspuns, verificarea ei pică; omul
//        restrânge regula la „Cocktailuri” și reîncearcă, respingerea pe cheia
//        primară se pierde și ea, iar rândul stocat (1,01) nu se potrivea în
//        bani cu NICIO încercare (1.005 × 100 = 100,4999… → 100, rândul → 101)
//        — deci „salvat”, ciorna pierdută, reducerea pe toate produsele. Acum
//        rândul e recunoscut drept prima încercare, iar fila trimite
//        modificarea id-ului (categoria, aceeași sumă), fără toast-ul
//        `saved_late`. Mock-ul creării rotunjește sumele ca baza. Mutațiile care
//        pică: `parseDecimalInput` readus în `go()` (sumele trimise cu trei
//        zecimale — prima jumătate; fără ea, editorul se închidea pe „salvat”)
//        sau `Math.round(n * 100) / 100` în loc de rotunjirea zecimală (1,005
//        pleca 1,00, nu 1,01 ca în bază — prima jumătate).
// Recenzia adversarială a lui cdcb6dd (mock-ul modificării se poartă acum ca
// baza: atinge rândul cu id-ul dat — cu garda, doar dacă `updated_at` e încă
// cel trimis —, îi scrie un `updated_at` nou și întoarce rândul atins sau
// `null`, fără eroare; `h.updateGuards` ține garda fiecărei modificări):
//   HHM27 modificarea unei reguli ȘTERSE pe alt dispozitiv: serverul răspunde
//        „niciun rând” → fila reîncarcă lista, regula lipsește → „regula nu mai
//        există” (fără sfatul de a reîncerca aceeași modificare), editorul
//        rămâne deschis cu ciorna, fără toast, iar închiderea lui reîncarcă
//        lista. La fel când modificarea rămâne FĂRĂ răspuns și lista de
//        verificare n-o mai are (nu „modificarea nu s-a salvat”). Comutatorul
//        „Oprește” pe o regulă ștearsă spune pe banner că nu mai există.
//        Control pozitiv: o modificare obișnuită (rândul există, neschimbat)
//        pleacă peste versiunea din listă și închide editorul. Mutațiile care
//        pică: rezultatul `null` ignorat în `saveUpdate` (sau `.select` scos —
//        editorul se închidea pe „salvat” peste o regulă ștearsă), rândul lipsă
//        din verificare tratat ca „nu s-a salvat”, `null` ignorat la comutator.
//   HHM28 modificarea peste o regulă schimbată pe alt dispozitiv după deschiderea
//        editorului (telefonul a OPRIT-o): garda `updated_at` nu se mai
//        potrivește, deci nimic nu se suprascrie — regula rămâne oprită —, iar
//        editorul spune conflictul, cu ciorna („Regulă activă imediat” încă
//        bifat). Sesiunea trece pe versiunea telefonului, deci a doua salvare,
//        deliberată, o suprascrie știind. Control pozitiv: a doua salvare, pe
//        un rând neschimbat de la re-armare, se salvează (ca prima salvare din
//        HHM27). Mutațiile care pică: garda scoasă (prima salvare repornea tăcut
//        Happy Hour-ul oprit de pe telefon — mig 077 reducea apoi fiecare
//        comandă QR/de ridicare) sau re-armarea scoasă (a doua salvare primea
//        din nou conflictul, la nesfârșit).
//   HHM29 un plafon de 0 — sau unul care se rotunjește la 0 bani, „0,004” —
//        pleacă `max_discount: null` („fără plafon”, ca golul și ca indiciul
//        de sub câmp): serverul plafona fiecare reducere la 0 (mig 077), deci
//        oaspetele plătea prețul întreg sub o insignă „−20%”. Un plafon de 0
//        STOCAT se vede pe card („(max 0 lei)” — serverul chiar plafonează la
//        el), iar editorul deschis pe el îl salvează „fără plafon”. Control
//        pozitiv: „5” pleacă 5. Mutațiile care pică: garda `capCents === 0`
//        scoasă (0 trimis ca plafon) sau condiția veche a cardului
//        (`!(max_discount > 0)` ascundea plafonul de 0).
//   HHM30 o sub-cerere (categoriile) picată la PRIMA încărcare se spune pe
//        banner — altfel selectul de categorii rămânea gol fără niciun motiv
//        vizibil —, iar la reîncărcarea de VERIFICARE nu atinge bannerul
//        (eroarea ei o spune editorul). Control pozitiv: o reîncărcare reușită
//        (după comutator) șterge bannerul. Mutațiile care pică: sub-cererea
//        sărită tăcut cu bannerul șters (codul de dinainte — prima jumătate)
//        sau `showErr` și la verificare (a doua).
//   HHM31 „niciun rând atins”, celelalte două ramuri: rândul are deja valorile
//        trimise (o încercare de dinainte, anulată la termen, a ajuns totuși
//        în bază după verificare) → salvat, cu toast-ul `saved_late`, fără o a
//        doua scriere; rândul are încă versiunea deschisă și totuși nu s-a
//        atins (RLS după o schimbare de rol) → mesajul de drepturi, nu
//        „modificată pe alt dispozitiv”. Control pozitiv: prima jumătate
//        închide editorul. Mutațiile care pică: ramura „valorile trimise =
//        salvat” scoasă (conflict fals peste propria salvare) sau ramura RLS
//        scoasă (conflict fals, la fiecare salvare).
// Recenzia adversarială a lui 55f115b (o creare care continuă ca modificare
// scrie doar peste o versiune a SESIUNII, nu peste ce a citit chiar atunci):
//   HHM32 crearea se comite fără răspuns, verificarea pică; managerul o vede
//        pe laptop și o OPREȘTE; omul reîncearcă cu același formular — 23505 pe
//        cheia primară, iar lista citită după arată o versiune pe care sesiunea
//        n-a trimis-o niciodată: conflict („modificată pe alt dispozitiv”),
//        NICIO modificare, regula rămâne oprită, ciorna rămâne („Regulă activă
//        imediat” bifat), cardul arată „OPRITĂ”. Sesiunea stă pe versiunea
//        laptopului: a doua salvare, deliberată, o suprascrie știind (control
//        pozitiv; rândul cu valorile unei încercări se modifică direct —
//        HHM19, HHM23). Mutația care pică: verificarea `own` scoasă din ramura
//        `stamp: null` (codul lui 55f115b: garda citită cu milisecunde înainte
//        de scriere se potrivea, regula oprită pornea din nou — mig 077 reducea
//        iar comenzile QR/de ridicare —, iar editorul se închidea pe „salvat”).
//   HHM33 o creare fără răspuns cu încercări DIFERITE: prima (20%) se comite
//        fără răspuns, verificarea pică, telefonul o oprește; omul corectează
//        la 30% și reîncearcă — respinsă de cheia primară, fără răspuns și ea —,
//        iar lista arată rândul cu valorile NICIUNEI încercări. Nu se știe care
//        a ajuns, deci nu e „salvat”: conflict, ciorna (30%) rămâne, nimic
//        scris; a doua salvare scrie peste versiunea telefonului. Control: cu
//        încercări IDENTICE, același rând schimbat pe alt dispozitiv e salvat
//        (`saved_late`, nicio scriere, oprirea rămâne — HHM10 pe două
//        încercări). Mutațiile care pică: „niciuna = salvat” necondiționat
//        (codul lui 55f115b: editorul se închidea pe „Regula s-a salvat”,
//        ciorna de 30% se pierdea, iar în bază rămânea 20%) sau conflict la
//        orice rând fără valorile vreunei încercări (controlul).
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ActiveRule, HappyHourRule } from '../../lib/happyHour'
import type { ConfirmOptions } from '../ui/confirm'
import promotionsRo from '../../i18n/ns/promotions/ro'
import {
  MSG_DUPLICATE,
  MSG_NETWORK,
  MSG_NOT_FOUND,
  MSG_NO_PERMISSION,
} from '../../lib/userMessages'

type NewRule = Omit<HappyHourRule, 'id' | 'restaurant_id' | 'created_at' | 'updated_at'>

const h = vi.hoisted(() => ({
  rules: [] as HappyHourRule[],
  // Regulile altui restaurant (HHM16); implicit `rules`.
  rulesBy: {} as Record<string, HappyHourRule[]>,
  created: [] as NewRule[],
  // Id-ul trimis de fiecare creare: id-ul SESIUNII editorului, retrimis la
  // fiecare reîncercare (HHM12–HHM14, HHM19, HHM22, HHM23).
  createdIds: [] as string[],
  // Următoarea creare (HHM23): „twice” = cererea livrată de DOUĂ ori de
  // transport — prima livrare se comite, a doua primește 23505 pe cheia
  // primară, iar răspunsul ei e cel care ajunge; „otherKey” = 23505 pe ALTĂ
  // constrângere unică (una adăugată mai târziu, ex. pe nume), fără rând.
  dupNext: null as null | 'twice' | 'otherKey',
  // La următoarea creare serverul face ce face mereu (o comite, sau o respinge
  // pe cheia primară dacă id-ul există), dar răspunsul se pierde pe drum
  // (HHM25): fetch respinge ca Safari, `TypeError: Load failed`, cod gol.
  loseNext: false,
  // Semnalul primit de fiecare creare (HHM10: anulată la termen).
  signals: [] as (AbortSignal | null)[],
  updated: [] as [string, Partial<HappyHourRule>][],
  // Garda fiecărei modificări (`ifUpdatedAt`, recenzia adversarială a lui
  // cdcb6dd): `updated_at`-ul versiunii peste care scrie editorul; `null` =
  // fără gardă (doar comutatorul de pe card).
  updateGuards: [] as (string | null)[],
  // RLS după o schimbare de rol: modificarea nu atinge niciun rând, fără eroare,
  // deși rândul există și e vizibil (HHM31).
  denyUpdates: false,
  // Contorul `updated_at`-urilor noi scrise de modificări (trigger-ul din mig 036).
  stampSeq: 0,
  deleted: [] as string[],
  // Cererea de creare/modificare rămâne „în aer” până o rezolvă testul (HHM2).
  pending: null as null | { resolve: () => void; reject: (e: unknown) => void },
  holdCreate: false,
  holdUpdate: false,
  // Încărcările listei: numărate, cu semnalul lor; fiecare consumă un pas din
  // plan („ok” implicit, „fail” refuzată, „hold” în aer până o eliberează testul).
  fetches: 0,
  fetchSignals: [] as (AbortSignal | null)[],
  fetchPlan: [] as ('ok' | 'fail' | 'hold')[],
  held: [] as { release: () => void }[],
  // Ordinea cererilor (reîncercarea pleacă direct, HHM12/HHM14; 23505 →
  // modificare, HHM19/HHM23).
  log: [] as string[],
  // Categoriile din bază și planul cererii lor, pe încărcare (HHM20): „ok”
  // implicit; „fail” = picată, „hold” = în aer până la anulare — ambele se
  // încheie ca în supabase-js, cu `{ data: null, error }`, fără să arunce.
  cats: [] as { id: string; name: string; emoji: string | null }[],
  catsPlan: [] as ('ok' | 'fail' | 'hold')[],
  // Regulile „active acum” și planul evaluării lor (HHM20).
  active: [] as ActiveRule[],
  evalPlan: [] as ('ok' | 'fail')[],
  toasts: [] as [string, string][],
  orders: [] as [string, string][],
  confirm: [] as ConfirmOptions[],
  answer: false,
  // Ca supabase-js: o cerere anulată se încheie cu eroarea `AbortError`. (În
  // `vi.hoisted`: factory-urile `vi.mock` sunt ridicate deasupra oricărei
  // constante a fișierului.)
  aborted: { message: 'AbortError: signal is aborted without reason', code: '20' },
  // Ca PostgREST la o cheie primară care există deja (mig 036: singura cheie
  // unică a tabelei).
  dup: {
    message: 'duplicate key value violates unique constraint "happy_hour_rules_pkey"',
    code: '23505',
  },
  // 23505 pe o constrângere unică ipotetică pe nume (HHM23, control).
  dupOther: {
    message:
      'duplicate key value violates unique constraint "happy_hour_rules_restaurant_id_name_key"',
    details: 'Key (restaurant_id, name)=(rest-1, Cină) already exists.',
    code: '23505',
  },
  lost: { message: 'TypeError: Load failed', code: '' },
}))

vi.mock('../ui/confirm', () => ({
  confirm: async (o: ConfirmOptions) => {
    h.confirm.push(o)
    return h.answer
  },
}))
vi.mock('../ui/useToast', () => {
  const push = (kind: string) => (m: string) => {
    h.toasts.push([kind, m])
  }
  const api = {
    success: push('success'),
    error: push('error'),
    warning: push('warning'),
    info: push('info'),
    dismiss: () => {},
  }
  return { useToast: () => api }
})
vi.mock('../../lib/happyHour', () => ({
  fetchHappyHourRules: (rid: string, signal?: AbortSignal) => {
    h.fetches += 1
    h.fetchSignals.push(signal ?? null)
    h.log.push('fetch')
    const list = () => [...(h.rulesBy[rid] ?? h.rules)]
    const step = h.fetchPlan.shift() ?? 'ok'
    if (step === 'ok') return Promise.resolve(list())
    if (step === 'fail') return Promise.reject({ message: 'TypeError: Failed to fetch' })
    return new Promise<HappyHourRule[]>((resolve, reject) => {
      h.held.push({ release: () => resolve(list()) })
      signal?.addEventListener('abort', () => reject(h.aborted))
    })
  },
  evaluateHappyHourForNow: () => {
    const step = h.evalPlan.shift() ?? 'ok'
    if (step === 'ok') return Promise.resolve([...h.active])
    return Promise.reject({ message: 'TypeError: Load failed', code: '' })
  },
  createHappyHourRule: (rid: string, id: string, fields: NewRule, signal?: AbortSignal) => {
    h.created.push(fields)
    h.createdIds.push(id)
    h.signals.push(signal ?? null)
    h.log.push('create')
    // Ca `numeric(10,2)` (mig 036): baza rotunjește ZECIMAL, cu jumătatea în
    // sus, numărul primit în JSON — 1.005 se stochează 1.01, nu 1.00 (HHM26).
    // (Doar pentru sumele din teste: fără exponent, nenegative.)
    const numeric2 = (v: number): number => {
      const [whole = '0', frac = ''] = String(v).split('.')
      const up = frac.length > 2 && frac.charAt(2) >= '5' ? 1 : 0
      return (Number(whole + frac.padEnd(2, '0').slice(0, 2)) + up) / 100
    }
    // O creare reușită e comisă: apare în lista următoare, cu sumele cum le
    // păstrează baza.
    const commit = (): HappyHourRule => {
      const row: HappyHourRule = {
        ...fields,
        discount_value: numeric2(fields.discount_value),
        max_discount: fields.max_discount == null ? null : numeric2(fields.max_discount),
        id,
        restaurant_id: rid,
        created_at: '2026-11-28T10:00:00Z',
        updated_at: '2026-11-28T10:00:00Z',
      }
      h.rules = [...h.rules, row]
      return row
    }
    // Ca baza: un id care există deja e respins de cheia primară, nu devine al
    // doilea rând. (Un test simulează o creare comisă al cărei răspuns s-a
    // pierdut adăugând el rândul în `h.rules`.)
    const exists = () => h.rules.some((r: HappyHourRule) => r.id === id)
    const dup = h.dupNext
    h.dupNext = null
    if (dup === 'twice') {
      if (!exists()) commit()
      return Promise.reject(h.dup)
    }
    if (dup === 'otherKey') return Promise.reject(h.dupOther)
    if (h.loseNext) {
      h.loseNext = false
      if (!exists()) commit()
      return Promise.reject(h.lost)
    }
    if (exists()) return Promise.reject(h.dup)
    if (!h.holdCreate) return Promise.resolve(commit())
    return new Promise<HappyHourRule>((resolve, reject) => {
      h.pending = { resolve: () => resolve(commit()), reject }
      signal?.addEventListener('abort', () => reject(h.aborted))
    })
  },
  updateHappyHourRule: (
    id: string,
    fields: Partial<HappyHourRule>,
    opts: { ifUpdatedAt?: string; signal?: AbortSignal } = {},
  ) => {
    h.updated.push([id, fields])
    h.updateGuards.push(opts.ifUpdatedAt ?? null)
    h.log.push('update')
    type Stamp = { id: string; updated_at: string }
    // Ca baza: UPDATE-ul atinge rândul cu acest id — cu garda, doar dacă are
    // încă `updated_at`-ul trimis —, îi scrie câmpurile și un `updated_at` NOU
    // (trigger-ul BEFORE UPDATE din mig 036). Altfel niciun rând, FĂRĂ eroare:
    // `null` (regula ștearsă, modificată între timp sau, cu `h.denyUpdates`,
    // ascunsă de RLS). Testele care simulează o modificare ajunsă fără răspuns
    // pun ele rândul în `h.rules`.
    const apply = (): Stamp | null => {
      if (h.denyUpdates) return null
      const row = h.rules.find(
        (r: HappyHourRule) =>
          r.id === id && (opts.ifUpdatedAt == null || r.updated_at === opts.ifUpdatedAt),
      )
      if (row == null) return null
      h.stampSeq += 1
      const next: HappyHourRule = {
        ...row,
        ...fields,
        updated_at: `2026-11-28T12:00:${String(h.stampSeq).padStart(2, '0')}Z`,
      }
      h.rules = h.rules.map((r: HappyHourRule) => (r.id === id ? next : r))
      return { id, updated_at: next.updated_at }
    }
    if (!h.holdUpdate) return Promise.resolve(apply())
    return new Promise<Stamp | null>((resolve, reject) => {
      h.pending = { resolve: () => resolve(apply()), reject }
      opts.signal?.addEventListener('abort', () => reject(h.aborted))
    })
  },
  deleteHappyHourRule: async (id: string) => {
    h.deleted.push(id)
  },
}))
vi.mock('../../lib/supabase', () => {
  type Res = { data: unknown[] | null; error: unknown }
  function builder(table: string) {
    const b: Record<string, unknown> = {}
    let signal: AbortSignal | undefined
    for (const m of ['select', 'eq']) b[m] = () => b
    b.abortSignal = (sig: AbortSignal) => {
      signal = sig
      return b
    }
    b.order = (col: string) => {
      h.orders.push([table, col])
      return b
    }
    b.then = (resolve: (v: Res) => unknown) => {
      const step = table === 'categories' ? (h.catsPlan.shift() ?? 'ok') : 'ok'
      const failed: Res = { data: null, error: { message: 'TypeError: Load failed', code: '' } }
      const res =
        step === 'ok'
          ? Promise.resolve<Res>({ data: table === 'categories' ? [...h.cats] : [], error: null })
          : step === 'fail'
            ? Promise.resolve(failed)
            : new Promise<Res>((done) => {
                signal?.addEventListener('abort', () => done({ data: null, error: h.aborted }))
              })
      return res.then(resolve)
    }
    return b
  }
  return { supabase: { from: (t: string) => builder(t) } }
})
vi.mock('../../hooks/usePollWhileVisible', () => ({ usePollWhileVisible: () => {} }))
vi.mock('../../hooks/useIsMobile', () => ({ useIsMobile: () => false }))

import HappyHourTab, { HAPPY_HOUR_SAVE_TIMEOUT_MS, HAPPY_HOUR_VERIFY_TIMEOUT_MS } from '../HappyHourTab'

// Versiunea rândurilor din `rule()` (`updated_at`) și cea a unei creări comise
// de mock-ul creării: garda pe care o poartă modificarea care le urmează.
const STAMP0 = '2026-11-01T10:00:00Z'
const COMMITTED = '2026-11-28T10:00:00Z'

function rule(over: Partial<HappyHourRule>): HappyHourRule {
  return {
    id: 'r1',
    restaurant_id: 'rest-1',
    name: 'Happy',
    is_active: true,
    starts_at: '17:00:00',
    ends_at: '19:00:00',
    days_of_week: [],
    scope: 'all',
    category_id: null,
    product_id: null,
    discount_type: 'percent',
    discount_value: 20,
    max_discount: null,
    created_at: '2026-11-01T10:00:00Z',
    updated_at: STAMP0,
    ...over,
  }
}

beforeEach(() => {
  h.rules = [rule({}), rule({ id: 'r2', name: 'Seara' })]
  h.rulesBy = {}
  h.created = []
  h.createdIds = []
  h.dupNext = null
  h.loseNext = false
  h.signals = []
  h.updated = []
  h.updateGuards = []
  h.denyUpdates = false
  h.stampSeq = 0
  h.deleted = []
  h.pending = null
  h.holdCreate = false
  h.holdUpdate = false
  h.fetches = 0
  h.fetchSignals = []
  h.fetchPlan = []
  h.held = []
  h.log = []
  h.cats = [
    { id: 'c1', name: 'Cocktailuri', emoji: '🍹' },
    { id: 'c2', name: 'Bere', emoji: '🍺' },
  ]
  h.catsPlan = []
  h.active = []
  h.evalPlan = []
  h.toasts = []
  h.orders = []
  h.confirm = []
  h.answer = false
})
// HHM10–HHM15, HHM20 și HHM22–HHM24 folosesc ceasul fals doar în jurul
// termenului; un test picat în mijloc nu are voie să-l lase următorului.
afterEach(() => {
  vi.useRealTimers()
})

// Avansează ceasul fals și lasă promisiunile să se așeze (tiparul din
// PayTableSheet.test.tsx). Doar `fireEvent` și interogări sincrone cât ceasul e
// fals: `userEvent` și `waitFor`/`findBy` își programează pașii pe `setTimeout`.
async function flush(ms = 0): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

async function openNew() {
  const user = userEvent.setup()
  render(<HappyHourTab restaurantId="rest-1" payAtTable={false} />)
  await screen.findByText('Seara')
  await user.click(screen.getByRole('button', { name: 'Regulă nouă' }))
  return { user, dlg: screen.getByRole('dialog', { name: 'Regulă nouă' }) }
}

describe('editorul Happy Hour (lotul C4a)', () => {
  it('HHM1 dialog real, cu câmpuri numite', async () => {
    const { user, dlg } = await openNew()
    expect(within(dlg).getByRole('button', { name: 'Creează regulă' })).toBeInTheDocument()
    expect(within(dlg).getByLabelText('Nume *')).toHaveAttribute('placeholder', 'ex: Happy Hour 17-19')
    expect(within(dlg).getByLabelText('De la')).toHaveValue('17:00')
    expect(within(dlg).getByLabelText('Până la')).toHaveValue('19:00')
    expect(within(dlg).getByRole('group', { name: 'Zilele săptămânii (gol = toate)' })).toBeInTheDocument()
    await user.click(within(dlg).getByRole('button', { name: 'Categorie' }))
    expect(within(dlg).getByRole('button', { name: 'Categorie' })).toHaveAttribute('aria-pressed', 'true')
    expect(within(dlg).getByRole('combobox', { name: 'Categorie' })).toBeInTheDocument()
  })

  it('HHM2 dublu-click: regula se creează o singură dată', async () => {
    h.holdCreate = true
    const { user, dlg } = await openNew()
    await user.type(within(dlg).getByLabelText('Nume *'), 'Seara de joi')
    const create = within(dlg).getByRole('button', { name: 'Creează regulă' })
    await user.dblClick(create)
    await user.click(create)
    expect(h.created).toHaveLength(1)
    const busy = within(dlg).getByRole('button', { name: 'Se salvează…' })
    expect(busy).toBeDisabled()

    // Refuzul deblochează butonul: a doua încercare pleacă (control).
    h.pending?.reject({ message: 'Nu ai voie.', code: '42501' })
    expect(await within(dlg).findByRole('button', { name: 'Creează regulă' })).toBeEnabled()
    h.holdCreate = false
    await user.click(within(dlg).getByRole('button', { name: 'Creează regulă' }))
    await waitFor(() => expect(h.created).toHaveLength(2))
  })

  it('HHM3 închiderea cu modificări întreabă; fără modificări, nu', async () => {
    const { user, dlg } = await openNew()
    // Control: neatins → „Anulează” închide direct, fără întrebare.
    await user.click(within(dlg).getByRole('button', { name: 'Anulează' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(h.confirm).toHaveLength(0)

    await user.click(screen.getByRole('button', { name: 'Regulă nouă' }))
    let open = screen.getByRole('dialog', { name: 'Regulă nouă' })
    await user.type(within(open).getByLabelText('Nume *'), 'Brunch')
    await user.click(within(open).getByRole('button', { name: 'Anulează' }))
    await waitFor(() => expect(h.confirm).toHaveLength(1))
    expect(h.confirm[0]).toMatchObject({ title: 'Renunți la modificări?', cancelLabel: 'Rămân în editor' })
    open = screen.getByRole('dialog', { name: 'Regulă nouă' })
    expect(within(open).getByLabelText('Nume *')).toHaveValue('Brunch')

    h.answer = true
    await user.click(within(open).getByRole('button', { name: 'Închide' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(h.confirm).toHaveLength(2)
    expect(h.created).toHaveLength(0)
  })

  it('HHM4 valoarea și plafonul cu virgulă; plafonul invalid e o eroare', async () => {
    const { user, dlg } = await openNew()
    await user.type(within(dlg).getByLabelText('Nume *'), 'Happy')
    const value = within(dlg).getByLabelText('Valoarea reducerii')
    await user.clear(value)
    await user.type(value, '12,5')
    const cap = within(dlg).getByLabelText('Plafon maxim în lei, opțional')
    await user.type(cap, 'abc')
    await user.click(within(dlg).getByRole('button', { name: 'Creează regulă' }))
    expect(within(dlg).getByRole('alert')).toHaveTextContent('Plafonul nu e un număr valid')
    expect(cap).toHaveAttribute('aria-invalid', 'true')
    expect(h.created).toHaveLength(0)

    await user.clear(cap)
    await user.type(cap, '7,5')
    await user.click(within(dlg).getByRole('button', { name: 'Creează regulă' }))
    await waitFor(() => expect(h.created).toHaveLength(1))
    expect(h.created[0]).toMatchObject({ discount_type: 'percent', discount_value: 12.5, max_discount: 7.5 })
  })

  it('HHM5 categoriile în ordinea meniului', async () => {
    render(<HappyHourTab restaurantId="rest-1" payAtTable={false} />)
    await screen.findByText('Seara')
    expect(h.orders).toContainEqual(['categories', 'display_order'])
    expect(h.orders).not.toContainEqual(['categories', 'position'])
  })

  it('HHM6 ștergerea cere confirmare', async () => {
    const user = userEvent.setup()
    render(<HappyHourTab restaurantId="rest-1" payAtTable={false} />)
    await screen.findByText('Seara')
    await user.click(screen.getByRole('button', { name: 'Șterge regula Seara' }))
    await waitFor(() => expect(h.confirm).toHaveLength(1))
    expect(h.confirm[0]).toMatchObject({
      title: 'Ștergi regula?',
      description: 'Vrei să ștergi Seara? Acțiunea e ireversibilă.',
      confirmLabel: 'Șterge',
      cancelLabel: 'Anulează',
      destructive: true,
    })
    expect(h.deleted).toEqual([])

    h.answer = true
    await user.click(screen.getByRole('button', { name: 'Șterge regula Seara' }))
    await waitFor(() => expect(h.deleted).toEqual(['r2']))
  })

  it('HHM7 o valoare sau un plafon prea mare e o eroare', async () => {
    const huge = '9'.repeat(309)
    const { user, dlg } = await openNew()
    await user.type(within(dlg).getByLabelText('Nume *'), 'Happy')
    const cap = within(dlg).getByLabelText('Plafon maxim în lei, opțional')
    fireEvent.change(cap, { target: { value: huge } })
    await user.click(within(dlg).getByRole('button', { name: 'Creează regulă' }))
    expect(within(dlg).getByRole('alert')).toHaveTextContent('Plafonul nu e un număr valid')
    expect(cap).toHaveAttribute('aria-invalid', 'true')
    expect(h.created).toHaveLength(0)

    await user.click(within(dlg).getByRole('button', { name: 'Sumă fixă (lei)' }))
    const value = within(dlg).getByLabelText('Valoarea reducerii')
    fireEvent.change(value, { target: { value: huge } })
    await user.click(within(dlg).getByRole('button', { name: 'Creează regulă' }))
    expect(within(dlg).getByRole('alert')).toHaveTextContent('Valoarea nu e un număr valid')
    expect(value).toHaveAttribute('aria-invalid', 'true')
    expect(h.created).toHaveLength(0)

    // Control: o sumă obișnuită pleacă.
    fireEvent.change(value, { target: { value: '50' } })
    await user.click(within(dlg).getByRole('button', { name: 'Creează regulă' }))
    await waitFor(() => expect(h.created).toHaveLength(1))
    expect(h.created[0]).toMatchObject({
      discount_type: 'amount',
      discount_value: 50,
      max_discount: null,
    })
  })

  it('HHM8 „Sumă fixă” șterge doar erorile de procent', async () => {
    const { user, dlg } = await openNew()
    await user.type(within(dlg).getByLabelText('Nume *'), 'Happy')
    await user.type(within(dlg).getByLabelText('Plafon maxim în lei, opțional'), 'abc')
    await user.click(within(dlg).getByRole('button', { name: 'Creează regulă' }))
    expect(within(dlg).getByRole('alert')).toHaveTextContent('Plafonul nu e un număr valid')
    await user.click(within(dlg).getByRole('button', { name: 'Sumă fixă (lei)' }))
    expect(within(dlg).queryByRole('alert')).toBeNull()
    expect(within(dlg).queryByLabelText('Plafon maxim în lei, opțional')).toBeNull()

    // „Procent max 100” nu se aplică unei sume în lei: 150 lei pleacă.
    await user.click(within(dlg).getByRole('button', { name: 'Procent (%)' }))
    const value = within(dlg).getByLabelText('Valoarea reducerii')
    await user.clear(value)
    await user.type(value, '150')
    await user.click(within(dlg).getByRole('button', { name: 'Creează regulă' }))
    expect(within(dlg).getByRole('alert')).toHaveTextContent('Procent max 100')
    await user.click(within(dlg).getByRole('button', { name: 'Sumă fixă (lei)' }))
    expect(within(dlg).queryByRole('alert')).toBeNull()
    expect(value).not.toHaveAttribute('aria-invalid')

    // Control: o eroare care încă se aplică (numele gol) rămâne.
    await user.click(within(dlg).getByRole('button', { name: 'Procent (%)' }))
    await user.clear(within(dlg).getByLabelText('Nume *'))
    await user.click(within(dlg).getByRole('button', { name: 'Creează regulă' }))
    expect(within(dlg).getByRole('alert')).toHaveTextContent('Numele e obligatoriu')
    await user.click(within(dlg).getByRole('button', { name: 'Sumă fixă (lei)' }))
    expect(within(dlg).getByRole('alert')).toHaveTextContent('Numele e obligatoriu')
    expect(h.created).toHaveLength(0)

    await user.type(within(dlg).getByLabelText('Nume *'), 'Happy')
    await user.click(within(dlg).getByRole('button', { name: 'Creează regulă' }))
    await waitFor(() => expect(h.created).toHaveLength(1))
    expect(h.created[0]).toMatchObject({
      discount_type: 'amount',
      discount_value: 150,
      max_discount: null,
    })
  })

  it('HHM9 cât se salvează, formularul și închiderea sunt blocate; refuzul le deblochează', async () => {
    h.holdCreate = true
    const { user, dlg } = await openNew()
    const name = within(dlg).getByLabelText('Nume *')
    await user.type(name, 'Brunch')
    await user.click(within(dlg).getByRole('button', { name: 'Creează regulă' }))
    expect(h.created).toHaveLength(1)
    expect(name).toBeDisabled()
    expect(within(dlg).getByLabelText('Valoarea reducerii')).toBeDisabled()
    expect(within(dlg).getByRole('button', { name: 'Categorie' })).toBeDisabled()
    expect(within(dlg).getByRole('button', { name: 'Anulează' })).toBeDisabled()

    // ✕ (în antetul dialogului, în afara formularului), Escape și fundalul nu
    // închid și nu întreabă, chiar dacă „Renunță” ar fi acceptat.
    h.answer = true
    await user.click(within(dlg).getByRole('button', { name: 'Închide' }))
    fireEvent.keyDown(document, { key: 'Escape' })
    await user.click(dlg.parentElement as HTMLElement)
    expect(h.confirm).toHaveLength(0)
    expect(screen.getByRole('dialog', { name: 'Regulă nouă' })).toBe(dlg)

    // Refuzul deblochează totul, cu ce s-a tastat.
    h.pending?.reject({ message: 'Nu ai voie.', code: '42501' })
    await waitFor(() => expect(name).toBeEnabled())
    expect(name).toHaveValue('Brunch')
    expect(within(dlg).getByRole('button', { name: 'Anulează' })).toBeEnabled()

    // Control: fără cerere în aer, ACELAȘI Escape întreabă (deci ajunge la
    // editor); refuzată, întrebarea lasă editorul deschis.
    h.answer = false
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(h.confirm).toHaveLength(1))
    expect(screen.getByRole('dialog', { name: 'Regulă nouă' })).toBe(dlg)

    // Control: după succes editorul se închide.
    await user.click(within(dlg).getByRole('button', { name: 'Creează regulă' }))
    expect(h.created).toHaveLength(2)
    h.pending?.resolve()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('HHM10 crearea fără răspuns, găsită de verificare după id: editorul se închide, cu mesaj', async () => {
    h.holdCreate = true
    const { user, dlg } = await openNew()
    const name = within(dlg).getByLabelText('Nume *')
    await user.type(name, 'Brunch')
    expect(h.fetches).toBe(1)

    vi.useFakeTimers()
    fireEvent.click(within(dlg).getByRole('button', { name: 'Creează regulă' }))
    await flush()
    expect(h.created).toHaveLength(1)
    const signal = h.signals[0]
    expect(signal?.aborted).toBe(false)

    // Control: cu 1 ms înainte de termen, totul e încă blocat, nimic reîncărcat.
    await flush(HAPPY_HOUR_SAVE_TIMEOUT_MS - 1)
    expect(name).toBeDisabled()
    expect(within(dlg).queryByRole('alert')).toBeNull()
    expect(signal?.aborted).toBe(false)
    expect(h.fetches).toBe(1)

    // La termen: cererea anulată, verificarea pornită (cu semnal propriu) și
    // editorul tot blocat cât ea e în aer.
    h.fetchPlan = ['hold']
    await flush(1)
    expect(signal?.aborted).toBe(true)
    expect(h.fetches).toBe(2)
    expect(h.fetchSignals[1]?.aborted).toBe(false)
    expect(name).toBeDisabled()
    expect(within(dlg).getByRole('button', { name: 'Se verifică…' })).toBeDisabled()

    // INSERT-ul ajunsese: lista arată rândul cu id-ul SESIUNII — cu altă
    // valoare decât cea trimisă (20), fiindcă alt dispozitiv l-a modificat
    // între timp. Tot al acestui editor e: confirmarea nu cere valorile.
    expect(h.created[0]).toMatchObject({ name: 'Brunch', discount_value: 20 })
    h.rules = [...h.rules, rule({ id: h.createdIds[0], name: 'Brunch', discount_value: 15 })]
    h.held[0].release()
    await flush()
    await flush()
    vi.useRealTimers()

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(h.toasts).toEqual([['success', promotionsRo.saved_late]])
    expect(screen.getByText('Brunch')).toBeInTheDocument()
    expect(h.created).toHaveLength(1)
    // Lista verificării e cea afișată: nicio încărcare în plus după închidere.
    expect(h.fetches).toBe(2)
  })

  it('HHM11 verificarea în fundal nu demontează editorul deschis (fila fără reguli)', async () => {
    h.rules = []
    h.holdCreate = true
    h.fetchPlan = ['hold']
    const user = userEvent.setup()
    render(<HappyHourTab restaurantId="rest-1" payAtTable={false} />)
    // Control: PRIMA încărcare ține spinnerul pe toată fila.
    expect(await screen.findByText('Se încarcă regulile...')).toBeInTheDocument()
    h.held[0].release()
    expect(await screen.findByText('Nicio regulă încă')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Regulă nouă' }))
    const dlg = screen.getByRole('dialog', { name: 'Regulă nouă' })
    const name = within(dlg).getByLabelText('Nume *')
    await user.type(name, 'Brunch')

    // Salvarea ajunge la termen; verificarea rămâne „în aer”.
    vi.useFakeTimers()
    h.fetchPlan = ['hold']
    fireEvent.click(within(dlg).getByRole('button', { name: 'Creează regulă' }))
    await flush(HAPPY_HOUR_SAVE_TIMEOUT_MS)
    expect(h.fetches).toBe(2)
    expect(screen.queryByText('Se încarcă regulile...')).toBeNull()
    expect(screen.getByRole('dialog', { name: 'Regulă nouă' })).toBe(dlg)
    expect(name).toHaveValue('Brunch')

    // Verificarea se întoarce fără regulă: același editor, deblocat, ciorna.
    h.held[1].release()
    await flush()
    await flush()
    vi.useRealTimers()
    expect(screen.queryByText('Se încarcă regulile...')).toBeNull()
    expect(screen.getByRole('dialog', { name: 'Regulă nouă' })).toBe(dlg)
    expect(name).toBeEnabled()
    expect(name).toHaveValue('Brunch')
    expect(within(dlg).getByRole('alert').textContent).toBe(promotionsRo.err_notSavedCreate)
    expect(screen.getByText('Nicio regulă încă')).toBeInTheDocument()
  })

  it('HHM12 o regulă existentă cu numele ciornei nu confirmă; reîncercarea retrimite același id', async () => {
    h.holdCreate = true
    const { user, dlg } = await openNew()
    const name = within(dlg).getByLabelText('Nume *')
    // „Seara” EXISTĂ dinainte (r2): nu e regula acestui editor.
    await user.type(name, 'Seara')

    vi.useFakeTimers()
    fireEvent.click(within(dlg).getByRole('button', { name: 'Creează regulă' }))
    await flush(HAPPY_HOUR_SAVE_TIMEOUT_MS)
    await flush()
    vi.useRealTimers()

    expect(h.fetches).toBe(2)
    expect(screen.getByRole('dialog', { name: 'Regulă nouă' })).toBe(dlg)
    expect(name).toBeEnabled()
    expect(name).toHaveValue('Seara')
    expect(within(dlg).getByRole('alert').textContent).toBe(promotionsRo.err_notSavedCreate)
    expect(h.toasts).toEqual([])

    // Reîncercarea: crearea DIRECT (nimic de lămurit înainte), cu ACELAȘI id;
    // reușită, lista se reîncarcă după ea.
    h.holdCreate = false
    h.log = []
    await user.click(within(dlg).getByRole('button', { name: 'Creează regulă' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(h.log).toEqual(['create', 'fetch'])
    expect(h.createdIds).toHaveLength(2)
    expect(h.createdIds[1]).toBe(h.createdIds[0])
    expect(h.updated).toEqual([])
    expect(h.toasts).toEqual([])
  })

  it('HHM13 id-ul e al sesiunii: o a doua regulă nouă cu același nume primește alt id', async () => {
    const { user, dlg } = await openNew()
    await user.type(within(dlg).getByLabelText('Nume *'), 'Brunch')
    await user.click(within(dlg).getByRole('button', { name: 'Creează regulă' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    // Control pozitiv: prima regulă se creează normal, cu un UUID.
    expect(await screen.findByText('Brunch')).toBeInTheDocument()
    expect(h.createdIds[0]).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    )

    // A doua regulă nouă, cu ACELAȘI nume (numele nu sunt unice) și altă
    // reducere: un rând NOU, nu modificarea primei.
    await user.click(screen.getByRole('button', { name: 'Regulă nouă' }))
    const dlg2 = screen.getByRole('dialog', { name: 'Regulă nouă' })
    await user.type(within(dlg2).getByLabelText('Nume *'), 'Brunch')
    const value = within(dlg2).getByLabelText('Valoarea reducerii')
    await user.clear(value)
    await user.type(value, '10')
    await user.click(within(dlg2).getByRole('button', { name: 'Creează regulă' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(h.createdIds).toHaveLength(2)
    expect(h.createdIds[1]).not.toBe(h.createdIds[0])
    expect(h.updated).toEqual([])
    const brunch = h.rules.filter((r: HappyHourRule) => r.name === 'Brunch')
    expect(brunch.map((r: HappyHourRule) => r.discount_value)).toEqual([20, 10])
  })

  it('HHM14 lista de verificare picată sau mută: editorul o spune; reîncercarea retrimite același id', async () => {
    h.holdCreate = true
    const { user, dlg } = await openNew()
    const name = within(dlg).getByLabelText('Nume *')
    await user.type(name, 'Brunch')
    const create = () => within(dlg).getByRole('button', { name: 'Creează regulă' })

    // Termenul salvării, apoi verificarea refuzată.
    vi.useFakeTimers()
    h.fetchPlan = ['fail']
    fireEvent.click(create())
    await flush(HAPPY_HOUR_SAVE_TIMEOUT_MS)
    await flush()
    expect(h.fetches).toBe(2)
    expect(name).toBeEnabled()
    expect(name).toHaveValue('Brunch')
    expect(within(dlg).getByRole('alert').textContent).toBe(promotionsRo.err_saveUnverified)

    // Reîncercarea: crearea pleacă DIRECT, cu același id (fără listă); rămâne
    // și ea fără răspuns, iar verificarea ei nu răspunde — are termen propriu.
    h.log = []
    h.fetchPlan = ['hold']
    fireEvent.click(create())
    await flush()
    expect(h.log).toEqual(['create'])
    expect(h.createdIds[1]).toBe(h.createdIds[0])
    await flush(HAPPY_HOUR_SAVE_TIMEOUT_MS)
    expect(h.fetches).toBe(3)
    const verifySignal = h.fetchSignals[2]
    // Control: cu 1 ms înainte de termenul verificării, încă în aer.
    await flush(HAPPY_HOUR_VERIFY_TIMEOUT_MS - 1)
    expect(within(dlg).getByRole('button', { name: 'Se verifică…' })).toBeDisabled()
    expect(verifySignal?.aborted).toBe(false)
    await flush(1)
    await flush()
    expect(verifySignal?.aborted).toBe(true)
    expect(name).toBeEnabled()
    expect(within(dlg).getByRole('alert').textContent).toBe(promotionsRo.err_saveUnverified)
    vi.useRealTimers()

    // Control: rețeaua revine — crearea, tot cu același id, reușește.
    h.holdCreate = false
    h.log = []
    await user.click(create())
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(h.log).toEqual(['create', 'fetch'])
    const id = h.createdIds[0]
    expect(h.createdIds).toEqual([id, id, id])
  })

  it('HHM15 modificarea fără răspuns: rândul cu valorile trimise = salvat; altfel nu', async () => {
    h.holdUpdate = true
    const user = userEvent.setup()
    render(<HappyHourTab restaurantId="rest-1" payAtTable={false} />)
    await screen.findByText('Seara')

    // Prima jumătate: modificarea ajunsese (rândul are exact valorile trimise).
    await user.click(screen.getAllByRole('button', { name: 'Editează' })[0])
    let dlg = screen.getByRole('dialog', { name: 'Editare regulă' })
    let value = within(dlg).getByLabelText('Valoarea reducerii')
    await user.clear(value)
    await user.type(value, '25')
    vi.useFakeTimers()
    fireEvent.click(within(dlg).getByRole('button', { name: 'Salvează modificări' }))
    await flush()
    expect(h.updated).toEqual([['r1', expect.objectContaining({ discount_value: 25 })]])
    h.rules = [rule({ discount_value: 25 }), rule({ id: 'r2', name: 'Seara' })]
    await flush(HAPPY_HOUR_SAVE_TIMEOUT_MS)
    await flush()
    vi.useRealTimers()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(h.toasts).toEqual([['success', promotionsRo.saved_late]])

    // A doua jumătate: rândul reîncărcat are încă valoarea veche.
    await user.click(screen.getAllByRole('button', { name: 'Editează' })[1])
    dlg = screen.getByRole('dialog', { name: 'Editare regulă' })
    value = within(dlg).getByLabelText('Valoarea reducerii')
    await user.clear(value)
    await user.type(value, '30')
    vi.useFakeTimers()
    fireEvent.click(within(dlg).getByRole('button', { name: 'Salvează modificări' }))
    await flush(HAPPY_HOUR_SAVE_TIMEOUT_MS)
    await flush()
    vi.useRealTimers()
    expect(screen.getByRole('dialog', { name: 'Editare regulă' })).toBe(dlg)
    expect(value).toBeEnabled()
    expect(value).toHaveValue('30')
    expect(within(dlg).getByRole('alert').textContent).toBe(promotionsRo.err_notSavedUpdate)
    expect(h.toasts).toHaveLength(1)
    expect(h.updated.map(([id]) => id)).toEqual(['r1', 'r2'])
  })

  it('HHM16 restaurant schimbat pe aceeași instanță: încărcarea veche întârziată nu mai scrie', async () => {
    h.rulesBy = { 'rest-2': [rule({ id: 'q1', restaurant_id: 'rest-2', name: 'Altă locație' })] }
    h.fetchPlan = ['hold']
    const { rerender } = render(<HappyHourTab restaurantId="rest-1" payAtTable={false} />)
    expect(await screen.findByText('Se încarcă regulile...')).toBeInTheDocument()

    rerender(<HappyHourTab restaurantId="rest-2" payAtTable={false} />)
    expect(await screen.findByText('Altă locație')).toBeInTheDocument()

    // Abia acum se întoarce încărcarea pentru rest-1.
    // Un macrotask: tot lanțul încărcării vechi (Promise.all → stare) se încheie.
    await act(async () => {
      h.held[0].release()
      await new Promise((r) => setTimeout(r, 0))
    })
    expect(screen.getByText('Altă locație')).toBeInTheDocument()
    expect(screen.queryByText('Seara')).toBeNull()
    expect(screen.queryByText('Se încarcă regulile...')).toBeNull()
  })

  it('HHM17 DashboardPage montează fila pe cheia restaurantului', () => {
    const keyed = (src: string, tag: string) =>
      new RegExp(`<${tag}\\s[^>]*\\bkey=\\{restaurant\\.id\\}`).test(src)
    // Controale pe surse sintetice: cu cheie da, fără cheie nu.
    expect(keyed('<X key={restaurant.id} a={1} />', 'X')).toBe(true)
    expect(keyed('<X a={restaurant.id} />\n<Y key={restaurant.id} />', 'X')).toBe(false)
    const dash = readFileSync(resolve(process.cwd(), 'src/pages/DashboardPage.tsx'), 'utf8')
    // Control: tiparul prinde cheia lui FloorPlanEditor (aceeași formă).
    expect(keyed(dash, 'FloorPlanEditor')).toBe(true)
    expect(keyed(dash, 'HappyHourTab')).toBe(true)
  })

  it('HHM18 lista refuzată la încărcare: o regulă nouă pleacă direct, iar reușita șterge bannerul', async () => {
    h.fetchPlan = ['fail']
    const user = userEvent.setup()
    render(<HappyHourTab restaurantId="rest-1" payAtTable={false} />)
    expect(await screen.findByText('Nicio regulă încă')).toBeInTheDocument()
    // Control pozitiv: bannerul încărcării picate e acolo.
    expect(screen.getByText(MSG_NETWORK)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Regulă nouă' }))
    const dlg = screen.getByRole('dialog', { name: 'Regulă nouă' })
    await user.type(within(dlg).getByLabelText('Nume *'), 'Brunch')
    h.log = []
    await user.click(within(dlg).getByRole('button', { name: 'Creează regulă' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    // Fără listă cerută înainte: crearea, apoi reîncărcarea de după succes.
    expect(h.log).toEqual(['create', 'fetch'])
    expect(h.created).toHaveLength(1)
    expect(await screen.findByText('Brunch')).toBeInTheDocument()
    expect(screen.getByText('Seara')).toBeInTheDocument()
    expect(screen.queryByText(MSG_NETWORK)).toBeNull()
  })

  it('HHM19 crearea căzută pe rețea e „fără răspuns”: se verifică, iar reîncercarea n-o dublează', async () => {
    h.holdCreate = true
    const { user, dlg } = await openNew()
    const name = within(dlg).getByLabelText('Nume *')
    await user.type(name, 'Brunch')
    const create = () => within(dlg).getByRole('button', { name: 'Creează regulă' })

    // Control pozitiv: un REFUZ al serverului (cu cod) e un răspuns — mesajul
    // lui, nicio verificare.
    await user.click(create())
    h.pending?.reject({ message: 'Nu ai voie.', code: '42501' })
    await waitFor(() => expect(within(dlg).getByRole('alert').textContent).toBe(MSG_NO_PERMISSION))
    expect(h.fetches).toBe(1)

    // INSERT-ul se comite, dar răspunsul se pierde: fetch respinge (Safari pe
    // trecerea Wi-Fi → 4G), iar la verificare rețeaua e încă jos.
    h.log = []
    await user.click(create())
    expect(h.log).toEqual(['create'])
    const id = h.createdIds[0]
    h.rules = [...h.rules, rule({ id, name: 'Brunch' })]
    h.fetchPlan = ['fail']
    h.pending?.reject({ message: 'TypeError: Load failed', code: '' })
    await waitFor(() =>
      expect(within(dlg).getByRole('alert').textContent).toBe(promotionsRo.err_saveUnverified),
    )
    expect(h.log).toEqual(['create', 'fetch'])
    expect(name).toBeEnabled()
    expect(name).toHaveValue('Brunch')

    // Rețeaua revine: reîncercarea retrimite ACELAȘI id, cheia primară o
    // respinge (23505), deci devine modificarea regulii comise — peste
    // versiunea citită întâi din listă, niciodată fără gardă.
    h.holdCreate = false
    h.log = []
    await user.click(create())
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(h.log).toEqual(['create', 'fetch', 'update', 'fetch'])
    expect(h.createdIds).toEqual([id, id, id])
    expect(h.updated).toEqual([[id, expect.objectContaining({ name: 'Brunch' })]])
    expect(h.updateGuards).toEqual([STAMP0])
    expect(h.rules.filter((r: HappyHourRule) => r.name === 'Brunch')).toHaveLength(1)
  })

  it('HHM20 verificarea cu sub-cereri picate sau anulate nu golește editorul deschis', async () => {
    h.holdCreate = true
    h.active = [
      {
        id: 'r1',
        name: 'Happy',
        scope: 'all',
        category_id: null,
        product_id: null,
        discount_type: 'percent',
        discount_value: 20,
        max_discount: null,
      },
    ]
    const { user, dlg } = await openNew()
    expect(screen.getByText('ACTIVĂ ACUM')).toBeInTheDocument()
    await user.type(within(dlg).getByLabelText('Nume *'), 'Brunch')
    await user.click(within(dlg).getByRole('button', { name: 'Categorie' }))
    const select = within(dlg).getByRole('combobox', { name: 'Categorie' })
    await user.selectOptions(select, 'c2')
    const options = () => within(select).getAllByRole('option').map((o: HTMLElement) => o.textContent)
    const initial = [promotionsRo.pick_category, '🍹 Cocktailuri', '🍺 Bere']
    expect(options()).toEqual(initial)
    expect(select).toHaveValue('c2')
    const create = () => within(dlg).getByRole('button', { name: 'Creează regulă' })

    // 1) Termenul salvării; la verificare regulile răspund, dar categoriile și
    //    evaluarea „active acum” pică.
    vi.useFakeTimers()
    h.catsPlan = ['fail']
    h.evalPlan = ['fail']
    fireEvent.click(create())
    await flush(HAPPY_HOUR_SAVE_TIMEOUT_MS)
    await flush()
    expect(h.fetches).toBe(2)
    expect(within(dlg).getByRole('alert').textContent).toBe(promotionsRo.err_notSavedCreate)
    expect(options()).toEqual(initial)
    expect(select).toHaveValue('c2')
    expect(screen.getByText('ACTIVĂ ACUM')).toBeInTheDocument()

    // 2) Reîncercarea rămâne și ea fără răspuns; la verificarea ei categoriile
    //    stau în aer până la termenul verificării, care le anulează. Regula
    //    „Prânz” (de pe alt dispozitiv) venise deja în lista acestei verificări
    //    abandonate.
    h.rules = [...h.rules, rule({ id: 'r4', name: 'Prânz' })]
    h.catsPlan = ['hold']
    fireEvent.click(create())
    await flush(HAPPY_HOUR_SAVE_TIMEOUT_MS)
    await flush(HAPPY_HOUR_VERIFY_TIMEOUT_MS)
    await flush()
    expect(h.fetches).toBe(3)
    expect(within(dlg).getByRole('alert').textContent).toBe(promotionsRo.err_saveUnverified)
    expect(options()).toEqual(initial)
    expect(select).toHaveValue('c2')
    expect(screen.queryByText('Prânz')).toBeNull()
    expect(h.created).toHaveLength(2)

    // Control pozitiv: o reîncărcare REUȘITĂ (după încă o încercare fără
    // răspuns) chiar aduce ce e nou — categoria „Vin”, regula „Prânz”.
    h.cats = [...h.cats, { id: 'c3', name: 'Vin', emoji: '🍷' }]
    fireEvent.click(create())
    await flush(HAPPY_HOUR_SAVE_TIMEOUT_MS)
    await flush()
    expect(h.fetches).toBe(4)
    expect(within(dlg).getByRole('alert').textContent).toBe(promotionsRo.err_notSavedCreate)
    expect(options()).toEqual([...initial, '🍷 Vin'])
    expect(select).toHaveValue('c2')
    expect(screen.getByText('Prânz')).toBeInTheDocument()
    expect(h.created).toHaveLength(3)
    expect(h.created[2]).toMatchObject({ scope: 'category', category_id: 'c2' })
    vi.useRealTimers()

    // Abia acum crearea primește răspuns: editorul se închide.
    h.holdCreate = false
    await user.click(create())
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(h.created).toHaveLength(4)
  })

  it('HHM21 modificarea căzută pe rețea: se verifică; la închidere lista se reîncarcă', async () => {
    h.holdUpdate = true
    const user = userEvent.setup()
    render(<HappyHourTab restaurantId="rest-1" payAtTable={false} />)
    await screen.findByText('Seara')

    // Prima jumătate: UPDATE-ul ajunsese, doar răspunsul s-a pierdut.
    await user.click(screen.getAllByRole('button', { name: 'Editează' })[0])
    let dlg = screen.getByRole('dialog', { name: 'Editare regulă' })
    let value = within(dlg).getByLabelText('Valoarea reducerii')
    await user.clear(value)
    await user.type(value, '25')
    await user.click(within(dlg).getByRole('button', { name: 'Salvează modificări' }))
    expect(h.updated).toEqual([['r1', expect.objectContaining({ discount_value: 25 })]])
    h.rules = [rule({ discount_value: 25 }), rule({ id: 'r2', name: 'Seara' })]
    h.pending?.reject({ message: 'TypeError: Failed to fetch', code: '' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(h.toasts).toEqual([['success', promotionsRo.saved_late]])
    expect(h.fetches).toBe(2)

    // A doua jumătate: n-a ajuns (rândul are valoarea veche); omul renunță, iar
    // lista se reîncarcă — cererea căzută poate fi comisă și după verificare.
    await user.click(screen.getAllByRole('button', { name: 'Editează' })[1])
    dlg = screen.getByRole('dialog', { name: 'Editare regulă' })
    value = within(dlg).getByLabelText('Valoarea reducerii')
    await user.clear(value)
    await user.type(value, '30')
    await user.click(within(dlg).getByRole('button', { name: 'Salvează modificări' }))
    h.pending?.reject({ message: 'TypeError: Load failed', code: '' })
    await waitFor(() =>
      expect(within(dlg).getByRole('alert').textContent).toBe(promotionsRo.err_notSavedUpdate),
    )
    expect(h.fetches).toBe(3)
    expect(value).toHaveValue('30')
    h.answer = true
    await user.click(within(dlg).getByRole('button', { name: 'Anulează' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(h.fetches).toBe(4))
  })

  it('HHM22 regula cu același nume de pe alt dispozitiv nu e a editorului; reîncercarea n-o atinge', async () => {
    h.holdCreate = true
    const { user, dlg } = await openNew()
    const name = within(dlg).getByLabelText('Nume *')
    await user.type(name, 'Brunch')
    const create = () => within(dlg).getByRole('button', { name: 'Creează regulă' })

    // Termenul; între timp telefonul a creat și el o regulă „Brunch” (alt id,
    // altă reducere), care apare în lista de verificare.
    vi.useFakeTimers()
    fireEvent.click(create())
    await flush()
    h.rules = [...h.rules, rule({ id: 'phone-1', name: 'Brunch', discount_value: 50 })]
    await flush(HAPPY_HOUR_SAVE_TIMEOUT_MS)
    await flush()
    vi.useRealTimers()

    expect(h.fetches).toBe(2)
    expect(screen.getByRole('dialog', { name: 'Regulă nouă' })).toBe(dlg)
    expect(name).toBeEnabled()
    expect(name).toHaveValue('Brunch')
    expect(within(dlg).getByRole('alert').textContent).toBe(promotionsRo.err_notSavedCreate)
    expect(h.toasts).toEqual([])
    // Regula telefonului e în lista din spate, dar nu e a acestui editor.
    expect(screen.getByText('Brunch')).toBeInTheDocument()

    // Reîncercarea: INSERT-ul cu ACELAȘI id, fără răspuns din nou — de data
    // asta a ajuns (control pozitiv: rândul cu id-ul sesiunii confirmă).
    const id = h.createdIds[0]
    h.log = []
    vi.useFakeTimers()
    fireEvent.click(create())
    await flush()
    expect(h.log).toEqual(['create'])
    expect(h.createdIds).toEqual([id, id])
    h.rules = [...h.rules, rule({ id, name: 'Brunch' })]
    await flush(HAPPY_HOUR_SAVE_TIMEOUT_MS)
    await flush()
    vi.useRealTimers()

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(h.toasts).toEqual([['success', promotionsRo.saved_late]])
    // Regula telefonului n-a fost atinsă: nicio modificare, reducerea ei rămâne.
    expect(h.updated).toEqual([])
    expect(h.rules.find((r: HappyHourRule) => r.id === 'phone-1')).toMatchObject({
      discount_value: 50,
    })
    expect(screen.getAllByText('Brunch')).toHaveLength(2)
  })

  it('HHM23 23505 pe cheia primară devine modificarea aceluiași id (și la prima trimitere); pe altă cheie, refuz', async () => {
    h.holdCreate = true
    const { user, dlg } = await openNew()
    await user.type(within(dlg).getByLabelText('Nume *'), 'Brunch')
    const create = () => within(dlg).getByRole('button', { name: 'Creează regulă' })

    vi.useFakeTimers()
    fireEvent.click(create())
    await flush(HAPPY_HOUR_SAVE_TIMEOUT_MS)
    await flush()
    vi.useRealTimers()
    expect(within(dlg).getByRole('alert').textContent).toBe(promotionsRo.err_notSavedCreate)

    // INSERT-ul anulat a fost totuși comis DUPĂ verificare; omul schimbă
    // valoarea și reîncearcă.
    const id = h.createdIds[0]
    h.rules = [...h.rules, rule({ id, name: 'Brunch' })]
    const value = within(dlg).getByLabelText('Valoarea reducerii')
    await user.clear(value)
    await user.type(value, '25')
    h.holdCreate = false
    h.log = []
    await user.click(create())
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    // 23505 fără o listă proaspătă: versiunea rândului se citește ÎNTÂI, iar
    // modificarea pleacă peste ea (recenzia adversarială a lui cdcb6dd).
    expect(h.log).toEqual(['create', 'fetch', 'update', 'fetch'])
    expect(h.createdIds).toEqual([id, id])
    expect(h.updated).toEqual([
      [id, expect.objectContaining({ name: 'Brunch', discount_value: 25 })],
    ])
    expect(h.updateGuards).toEqual([STAMP0])
    expect(h.rules.filter((r: HappyHourRule) => r.name === 'Brunch')).toHaveLength(1)
    expect(h.toasts).toEqual([])

    // 23505 pe cheia primară la PRIMA trimitere a unei sesiuni noi: id-ul e un
    // UUID proaspăt, deci rândul nu poate fi decât al ei — aceeași cerere
    // livrată de două ori de transport, prima livrare comisă. Nu e un refuz:
    // devine modificarea aceluiași id, iar editorul se închide.
    await user.click(screen.getByRole('button', { name: 'Regulă nouă' }))
    const dlg2 = screen.getByRole('dialog', { name: 'Regulă nouă' })
    await user.type(within(dlg2).getByLabelText('Nume *'), 'Prânz')
    h.dupNext = 'twice'
    h.log = []
    await user.click(within(dlg2).getByRole('button', { name: 'Creează regulă' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    const id2 = h.createdIds[2]
    expect(id2).not.toBe(id)
    expect(h.log).toEqual(['create', 'fetch', 'update', 'fetch'])
    expect(h.updated[1]).toEqual([id2, expect.objectContaining({ name: 'Prânz' })])
    expect(h.updateGuards).toEqual([STAMP0, COMMITTED])
    expect(h.rules.filter((r: HappyHourRule) => r.name === 'Prânz')).toHaveLength(1)
    expect(h.toasts).toEqual([])

    // Control: 23505 pe ALTĂ constrângere unică (una adăugată mai târziu, ex. pe
    // nume) e un refuz real — mesajul lui, editorul deschis, nicio modificare.
    await user.click(screen.getByRole('button', { name: 'Regulă nouă' }))
    const dlg3 = screen.getByRole('dialog', { name: 'Regulă nouă' })
    await user.type(within(dlg3).getByLabelText('Nume *'), 'Cină')
    h.dupNext = 'otherKey'
    await user.click(within(dlg3).getByRole('button', { name: 'Creează regulă' }))
    await waitFor(() => expect(within(dlg3).getByRole('alert').textContent).toBe(MSG_DUPLICATE))
    expect(screen.getByRole('dialog', { name: 'Regulă nouă' })).toBe(dlg3)
    expect(h.updated).toHaveLength(2)
  })

  it('HHM24 eroarea primei încărcări rămâne pe banner peste o verificare abandonată', async () => {
    h.fetchPlan = ['fail']
    h.holdCreate = true
    const user = userEvent.setup()
    render(<HappyHourTab restaurantId="rest-1" payAtTable={false} />)
    expect(await screen.findByText('Nicio regulă încă')).toBeInTheDocument()
    expect(screen.getByText(MSG_NETWORK)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Regulă nouă' }))
    const dlg = screen.getByRole('dialog', { name: 'Regulă nouă' })
    await user.type(within(dlg).getByLabelText('Nume *'), 'Brunch')

    // Termenul salvării; verificarea nu răspunde. Cât e în aer, bannerul rămâne.
    vi.useFakeTimers()
    h.fetchPlan = ['hold']
    fireEvent.click(within(dlg).getByRole('button', { name: 'Creează regulă' }))
    await flush(HAPPY_HOUR_SAVE_TIMEOUT_MS)
    expect(h.fetches).toBe(2)
    expect(within(dlg).getByRole('button', { name: 'Se verifică…' })).toBeDisabled()
    expect(screen.getByText(MSG_NETWORK)).toBeInTheDocument()

    // Verificarea e abandonată la termenul ei: editorul spune „nu se știe”,
    // bannerul rămâne.
    await flush(HAPPY_HOUR_VERIFY_TIMEOUT_MS)
    await flush()
    vi.useRealTimers()
    expect(h.fetchSignals[1]?.aborted).toBe(true)
    expect(within(dlg).getByRole('alert').textContent).toBe(promotionsRo.err_saveUnverified)
    expect(screen.getByText(MSG_NETWORK)).toBeInTheDocument()

    // Omul renunță; lista se reîncarcă la închidere și stă în aer: bannerul
    // rămâne și deasupra lui „Nicio regulă încă”.
    h.fetchPlan = ['hold']
    h.answer = true
    await user.click(within(dlg).getByRole('button', { name: 'Anulează' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(h.fetches).toBe(3)
    expect(screen.getByText('Nicio regulă încă')).toBeInTheDocument()
    expect(screen.getByText(MSG_NETWORK)).toBeInTheDocument()

    // Control pozitiv: reîncărcarea REUȘITĂ șterge bannerul și aduce lista.
    h.held[1].release()
    expect(await screen.findByText('Seara')).toBeInTheDocument()
    expect(screen.queryByText(MSG_NETWORK)).toBeNull()
    expect(screen.queryByText('Nicio regulă încă')).toBeNull()
  })

  it('HHM25 reîncercarea cu alte valori, respinsă fără răspuns: rândul primei încercări → modificarea id-ului', async () => {
    const { user, dlg } = await openNew()
    await user.type(within(dlg).getByLabelText('Nume *'), 'Brunch')
    const value = within(dlg).getByLabelText('Valoarea reducerii')
    const create = () => within(dlg).getByRole('button', { name: 'Creează regulă' })

    // Prima încercare (20%) se comite, răspunsul se pierde, iar lista de
    // verificare pică: „nu se știe”.
    h.loseNext = true
    h.fetchPlan = ['fail']
    await user.click(create())
    await waitFor(() =>
      expect(within(dlg).getByRole('alert').textContent).toBe(promotionsRo.err_saveUnverified),
    )
    const id = h.createdIds[0]
    expect(h.rules.find((r: HappyHourRule) => r.id === id)).toMatchObject({ discount_value: 20 })

    // Omul corectează la 30% și reîncearcă: cheia primară respinge INSERT-ul,
    // răspunsul se pierde din nou, iar lista (acum reușită) arată rândul
    // sesiunii cu 20%. Fila trimite modificarea id-ului cu 30%.
    await user.clear(value)
    await user.type(value, '30')
    h.loseNext = true
    h.log = []
    await user.click(create())
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(h.log).toEqual(['create', 'fetch', 'update', 'fetch'])
    expect(h.createdIds).toEqual([id, id])
    expect(h.created[1]).toMatchObject({ name: 'Brunch', discount_value: 30 })
    expect(h.updated).toEqual([
      [id, expect.objectContaining({ name: 'Brunch', discount_value: 30 })],
    ])
    // Peste versiunea pe care tocmai a citit-o verificarea.
    expect(h.updateGuards).toEqual([COMMITTED])
    expect(h.rules.filter((r: HappyHourRule) => r.name === 'Brunch')).toHaveLength(1)
    // Confirmarea e cea obișnuită a modificării, nu „s-a salvat după ce
    // conexiunea și-a revenit” peste valorile primei încercări.
    expect(h.toasts).toEqual([])
  })

  it('HHM26 sumele pleacă rotunjite ca în bază; o sumă cu trei zecimale nu ascunde încercarea de dinainte', async () => {
    const { user, dlg } = await openNew()
    await user.type(within(dlg).getByLabelText('Nume *'), 'Brunch')
    const value = within(dlg).getByLabelText('Valoarea reducerii')
    await user.clear(value)
    await user.type(value, '1,005')
    await user.type(within(dlg).getByLabelText('Plafon maxim în lei, opțional'), '9,995')
    const create = () => within(dlg).getByRole('button', { name: 'Creează regulă' })

    // Prima încercare (toate produsele) se comite, răspunsul se pierde, iar
    // lista de verificare pică: „nu se știe”. Cererea poartă deja sumele pe
    // care le păstrează baza, nu textul cu trei zecimale.
    h.loseNext = true
    h.fetchPlan = ['fail']
    await user.click(create())
    await waitFor(() =>
      expect(within(dlg).getByRole('alert').textContent).toBe(promotionsRo.err_saveUnverified),
    )
    const id = h.createdIds[0]
    expect(h.created[0]).toMatchObject({ scope: 'all', discount_value: 1.01, max_discount: 10 })
    expect(h.rules.find((r: HappyHourRule) => r.id === id)).toMatchObject({
      scope: 'all',
      discount_value: 1.01,
      max_discount: 10,
    })

    // Omul restrânge regula la „Cocktailuri” și reîncearcă: cheia primară
    // respinge INSERT-ul, răspunsul se pierde din nou, iar lista arată rândul
    // primei încercări. E recunoscut (sumele se potrivesc în bani), deci fila
    // trimite modificarea id-ului cu ce e acum în formular.
    await user.click(within(dlg).getByRole('button', { name: 'Categorie' }))
    await user.selectOptions(within(dlg).getByRole('combobox', { name: 'Categorie' }), 'c1')
    h.loseNext = true
    h.log = []
    await user.click(create())
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(h.log).toEqual(['create', 'fetch', 'update', 'fetch'])
    expect(h.createdIds).toEqual([id, id])
    expect(h.updated).toEqual([
      [
        id,
        expect.objectContaining({
          scope: 'category',
          category_id: 'c1',
          discount_value: 1.01,
          max_discount: 10,
        }),
      ],
    ])
    expect(h.rules.filter((r: HappyHourRule) => r.name === 'Brunch')).toHaveLength(1)
    expect(h.toasts).toEqual([])
  })

  it('HHM27 modificarea unei reguli șterse între timp: „nu mai există”, ciorna rămâne; o modificare obișnuită se închide', async () => {
    h.rules = [rule({}), rule({ id: 'r2', name: 'Seara' }), rule({ id: 'r3', name: 'Prânz' })]
    const user = userEvent.setup()
    render(<HappyHourTab restaurantId="rest-1" payAtTable={false} />)
    await screen.findByText('Seara')
    const edit = (i: number) => user.click(screen.getAllByRole('button', { name: 'Editează' })[i])
    const editor = () => screen.getByRole('dialog', { name: 'Editare regulă' })
    const save = (d: HTMLElement) =>
      within(d).getByRole('button', { name: 'Salvează modificări' })

    // Control pozitiv: rândul există, neschimbat — modificarea pleacă peste
    // versiunea din listă, îl atinge, iar editorul se închide, fără toast.
    await edit(0)
    let dlg = editor()
    let value = within(dlg).getByLabelText('Valoarea reducerii')
    await user.clear(value)
    await user.type(value, '25')
    await user.click(save(dlg))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(h.updated).toEqual([['r1', expect.objectContaining({ discount_value: 25 })]])
    expect(h.updateGuards).toEqual([STAMP0])
    expect(h.rules.find((r: HappyHourRule) => r.id === 'r1')).toMatchObject({ discount_value: 25 })
    expect(h.toasts).toEqual([])

    // „Seara” e ștearsă pe alt dispozitiv după ce lista s-a încărcat. Serverul
    // răspunde „niciun rând”; fila reîncarcă lista și află că regula lipsește.
    await edit(1)
    dlg = editor()
    value = within(dlg).getByLabelText('Valoarea reducerii')
    await user.clear(value)
    await user.type(value, '30')
    h.rules = h.rules.filter((r: HappyHourRule) => r.id !== 'r2')
    const fetches = h.fetches
    h.log = []
    await user.click(save(dlg))
    await waitFor(() =>
      expect(within(dlg).getByRole('alert').textContent).toBe(promotionsRo.err_ruleGone),
    )
    expect(h.log).toEqual(['update', 'fetch'])
    expect(screen.getByRole('dialog', { name: 'Editare regulă' })).toBe(dlg)
    expect(value).toBeEnabled()
    expect(value).toHaveValue('30')
    expect(h.toasts).toEqual([])
    // Cardul regulii șterse a dispărut din lista din spate.
    expect(screen.queryByText('Seara')).toBeNull()
    // Închiderea editorului reîncarcă lista.
    h.answer = true
    await user.click(within(dlg).getByRole('button', { name: 'Anulează' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(h.fetches).toBe(fetches + 2))

    // A doua cale: modificarea lui „Prânz” rămâne FĂRĂ răspuns, iar lista de
    // verificare n-o mai are — același mesaj, nu „modificarea nu s-a salvat”.
    await edit(1)
    dlg = editor()
    value = within(dlg).getByLabelText('Valoarea reducerii')
    await user.clear(value)
    await user.type(value, '35')
    h.holdUpdate = true
    vi.useFakeTimers()
    fireEvent.click(save(dlg))
    await flush()
    expect(h.updated[h.updated.length - 1]).toEqual([
      'r3',
      expect.objectContaining({ discount_value: 35 }),
    ])
    h.rules = h.rules.filter((r: HappyHourRule) => r.id !== 'r3')
    await flush(HAPPY_HOUR_SAVE_TIMEOUT_MS)
    await flush()
    vi.useRealTimers()
    expect(within(dlg).getByRole('alert').textContent).toBe(promotionsRo.err_ruleGone)
    expect(value).toBeEnabled()
    expect(value).toHaveValue('35')
    expect(h.toasts).toEqual([])
    h.holdUpdate = false
    await user.click(within(dlg).getByRole('button', { name: 'Anulează' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    // Comutatorul de pe card, pe o regulă ștearsă între timp: nu mai tace.
    h.rules = []
    await user.click(screen.getByRole('button', { name: 'Oprește' }))
    expect(await screen.findByText(MSG_NOT_FOUND)).toBeInTheDocument()
    expect(h.updateGuards[h.updateGuards.length - 1]).toBeNull()
    // Reîncărcarea pornită de comutator nu șterge mesajul.
    await waitFor(() => expect(screen.queryByText('Happy')).toBeNull())
    expect(screen.getByText(MSG_NOT_FOUND)).toBeInTheDocument()
  })

  it('HHM28 modificarea peste o regulă schimbată pe alt dispozitiv: nu o suprascrie; a doua salvare, da', async () => {
    const user = userEvent.setup()
    render(<HappyHourTab restaurantId="rest-1" payAtTable={false} />)
    await screen.findByText('Seara')
    await user.click(screen.getAllByRole('button', { name: 'Editează' })[0])
    const dlg = screen.getByRole('dialog', { name: 'Editare regulă' })
    const value = within(dlg).getByLabelText('Valoarea reducerii')
    const active = within(dlg).getByRole('checkbox', { name: promotionsRo.field_active })
    const save = () => within(dlg).getByRole('button', { name: 'Salvează modificări' })
    await user.clear(value)
    await user.type(value, '25')
    expect(active).toBeChecked()

    // Telefonul OPREȘTE regula după ce editorul s-a deschis: alt `updated_at`.
    const PHONE = '2026-11-28T11:30:00Z'
    h.rules = h.rules.map((r: HappyHourRule) =>
      r.id === 'r1' ? { ...r, is_active: false, updated_at: PHONE } : r,
    )
    h.log = []
    await user.click(save())
    await waitFor(() =>
      expect(within(dlg).getByRole('alert').textContent).toBe(promotionsRo.err_ruleChanged),
    )
    expect(h.log).toEqual(['update', 'fetch'])
    expect(h.updateGuards).toEqual([STAMP0])
    // Nimic suprascris: regula rămâne oprită, cu reducerea telefonului.
    expect(h.rules.find((r: HappyHourRule) => r.id === 'r1')).toMatchObject({
      is_active: false,
      discount_value: 20,
      updated_at: PHONE,
    })
    // Ciorna rămâne, iar cardul din spate arată deja starea telefonului.
    expect(screen.getByRole('dialog', { name: 'Editare regulă' })).toBe(dlg)
    expect(value).toBeEnabled()
    expect(value).toHaveValue('25')
    expect(active).toBeChecked()
    expect(screen.getByText(promotionsRo.status_off)).toBeInTheDocument()
    expect(h.toasts).toEqual([])

    // A doua salvare, deliberată: pleacă peste versiunea telefonului și o
    // suprascrie știind (control pozitiv: rândul n-a mai fost schimbat).
    h.log = []
    await user.click(save())
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(h.log).toEqual(['update', 'fetch'])
    expect(h.updateGuards).toEqual([STAMP0, PHONE])
    expect(h.rules.find((r: HappyHourRule) => r.id === 'r1')).toMatchObject({
      is_active: true,
      discount_value: 25,
    })
    expect(h.toasts).toEqual([])
  })

  it('HHM29 un plafon de 0 (sau rotunjit la 0) pleacă „fără plafon”; un plafon de 0 stocat se vede pe card', async () => {
    h.rules = [
      rule({}),
      rule({ id: 'r2', name: 'Seara' }),
      rule({ id: 'r3', name: 'Zero', max_discount: 0 }),
    ]
    const user = userEvent.setup()
    render(<HappyHourTab restaurantId="rest-1" payAtTable={false} />)
    await screen.findByText('Seara')
    // Cardul spune ce face serverul cu un plafon stocat de 0: „(max 0 lei)”.
    const pct = promotionsRo.card_offPct.replace('{value}', '20')
    const capText = promotionsRo.card_cap.replace('{amount}', '0')
    expect(screen.getByText(`${pct} ${capText}`)).toBeInTheDocument()
    // Control: fără plafon, doar procentul.
    expect(screen.getAllByText(pct)).toHaveLength(2)

    // Editorul deschis pe el pornește cu „0”, cu indiciul legat de câmp;
    // salvat, plafonul devine „fără plafon”.
    await user.click(screen.getAllByRole('button', { name: 'Editează' })[2])
    const dlg = screen.getByRole('dialog', { name: 'Editare regulă' })
    const cap = within(dlg).getByLabelText('Plafon maxim în lei, opțional')
    expect(cap).toHaveValue('0')
    const hint = within(dlg).getByText(promotionsRo.field_capHint)
    expect(cap).toHaveAttribute('aria-describedby', hint.id)
    await user.click(within(dlg).getByRole('button', { name: 'Salvează modificări' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(h.updated).toEqual([['r3', expect.objectContaining({ max_discount: null })]])

    // Regulile noi: „0” și „0,004” = fără plafon; control pozitiv: „5” = 5.
    const cases: [string, number | null][] = [
      ['0', null],
      ['0,004', null],
      ['5', 5],
    ]
    for (const [text, want] of cases) {
      await user.click(screen.getByRole('button', { name: 'Regulă nouă' }))
      const d = screen.getByRole('dialog', { name: 'Regulă nouă' })
      await user.type(within(d).getByLabelText('Nume *'), `Plafon ${text}`)
      await user.type(within(d).getByLabelText('Plafon maxim în lei, opțional'), text)
      await user.click(within(d).getByRole('button', { name: 'Creează regulă' }))
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
      expect(h.created[h.created.length - 1]).toMatchObject({
        name: `Plafon ${text}`,
        discount_type: 'percent',
        max_discount: want,
      })
    }
    expect(h.created).toHaveLength(3)
  })

  it('HHM30 categoriile picate la prima încărcare se spun pe banner; la verificare, nu', async () => {
    h.catsPlan = ['fail']
    h.holdCreate = true
    const user = userEvent.setup()
    render(<HappyHourTab restaurantId="rest-1" payAtTable={false} />)
    await screen.findByText('Seara')
    // Prima încărcare: regulile au venit, categoriile nu — bannerul o spune.
    expect(screen.getByText(MSG_NETWORK)).toBeInTheDocument()

    // Control pozitiv: o reîncărcare reușită (după comutatorul unei reguli)
    // șterge bannerul.
    await user.click(screen.getAllByRole('button', { name: 'Oprește' })[0])
    await waitFor(() => expect(screen.queryByText(MSG_NETWORK)).toBeNull())

    // Verificarea unei creări fără răspuns, cu categoriile picate: bannerul
    // rămâne neatins — eroarea o spune editorul.
    await user.click(screen.getByRole('button', { name: 'Regulă nouă' }))
    const dlg = screen.getByRole('dialog', { name: 'Regulă nouă' })
    await user.type(within(dlg).getByLabelText('Nume *'), 'Brunch')
    vi.useFakeTimers()
    h.catsPlan = ['fail']
    fireEvent.click(within(dlg).getByRole('button', { name: 'Creează regulă' }))
    await flush(HAPPY_HOUR_SAVE_TIMEOUT_MS)
    await flush()
    vi.useRealTimers()
    expect(h.catsPlan).toEqual([])
    expect(within(dlg).getByRole('alert').textContent).toBe(promotionsRo.err_notSavedCreate)
    expect(screen.queryByText(MSG_NETWORK)).toBeNull()
  })

  it('HHM31 niciun rând atins: valorile trimise deja în bază = salvat; rândul neschimbat = refuz (RLS)', async () => {
    h.holdUpdate = true
    const user = userEvent.setup()
    render(<HappyHourTab restaurantId="rest-1" payAtTable={false} />)
    await screen.findByText('Seara')
    await user.click(screen.getAllByRole('button', { name: 'Editează' })[0])
    let dlg = screen.getByRole('dialog', { name: 'Editare regulă' })
    let value = within(dlg).getByLabelText('Valoarea reducerii')
    await user.clear(value)
    await user.type(value, '25')

    // Prima încercare rămâne fără răspuns; la verificare rândul are încă 20%.
    vi.useFakeTimers()
    fireEvent.click(within(dlg).getByRole('button', { name: 'Salvează modificări' }))
    await flush(HAPPY_HOUR_SAVE_TIMEOUT_MS)
    await flush()
    vi.useRealTimers()
    expect(within(dlg).getByRole('alert').textContent).toBe(promotionsRo.err_notSavedUpdate)

    // Ea ajunge totuși în bază DUPĂ verificare, cu un `updated_at` nou. Reîncercarea
    // (aceeași gardă) nu atinge nimic, iar lista arată rândul cu valorile ei:
    // salvat — editorul se închide, cu toast, fără o a doua scriere.
    const LATE = '2026-11-28T11:45:00Z'
    h.rules = h.rules.map((r: HappyHourRule) =>
      r.id === 'r1' ? { ...r, discount_value: 25, updated_at: LATE } : r,
    )
    h.holdUpdate = false
    h.log = []
    await user.click(within(dlg).getByRole('button', { name: 'Salvează modificări' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(h.log).toEqual(['update', 'fetch'])
    expect(h.updateGuards).toEqual([STAMP0, STAMP0])
    expect(h.rules.find((r: HappyHourRule) => r.id === 'r1')).toMatchObject({ updated_at: LATE })
    expect(h.toasts).toEqual([['success', promotionsRo.saved_late]])

    // RLS: rândul are încă versiunea deschisă, dar modificarea nu atinge nimic.
    h.denyUpdates = true
    await user.click(screen.getAllByRole('button', { name: 'Editează' })[1])
    dlg = screen.getByRole('dialog', { name: 'Editare regulă' })
    value = within(dlg).getByLabelText('Valoarea reducerii')
    await user.clear(value)
    await user.type(value, '40')
    h.log = []
    await user.click(within(dlg).getByRole('button', { name: 'Salvează modificări' }))
    await waitFor(() => expect(within(dlg).getByRole('alert').textContent).toBe(MSG_NO_PERMISSION))
    expect(h.log).toEqual(['update', 'fetch'])
    expect(screen.getByRole('dialog', { name: 'Editare regulă' })).toBe(dlg)
    expect(value).toBeEnabled()
    expect(value).toHaveValue('40')
    expect(h.rules.find((r: HappyHourRule) => r.id === 'r2')).toMatchObject({
      discount_value: 20,
      updated_at: STAMP0,
    })
    expect(h.toasts).toHaveLength(1)
  })

  it('HHM32 23505 pe cheia primară peste o regulă schimbată pe alt dispozitiv: conflict, nimic scris; a doua salvare, da', async () => {
    const { user, dlg } = await openNew()
    const name = within(dlg).getByLabelText('Nume *')
    await user.type(name, 'Brunch')
    const active = within(dlg).getByRole('checkbox', { name: promotionsRo.field_active })
    const create = () => within(dlg).getByRole('button', { name: 'Creează regulă' })

    // INSERT-ul se comite, răspunsul se pierde, iar lista de verificare pică:
    // „nu se știe”. Regula e deja ACTIVĂ în bază.
    h.loseNext = true
    h.fetchPlan = ['fail']
    await user.click(create())
    await waitFor(() =>
      expect(within(dlg).getByRole('alert').textContent).toBe(promotionsRo.err_saveUnverified),
    )
    const id = h.createdIds[0]
    expect(h.rules.find((r: HappyHourRule) => r.id === id)).toMatchObject({
      is_active: true,
      updated_at: COMMITTED,
    })

    // Managerul o vede pe laptop și o OPREȘTE: alt `updated_at`.
    const LAPTOP = '2026-11-28T11:30:00Z'
    h.rules = h.rules.map((r: HappyHourRule) =>
      r.id === id ? { ...r, is_active: false, updated_at: LAPTOP } : r,
    )

    // Reîncercarea, cu același formular: cheia primară o respinge (23505, cu
    // răspuns), iar lista citită după arată o versiune pe care sesiunea n-a
    // trimis-o niciodată. Conflict: nicio modificare, regula rămâne oprită.
    h.log = []
    await user.click(create())
    await waitFor(() =>
      expect(within(dlg).getByRole('alert').textContent).toBe(promotionsRo.err_ruleChanged),
    )
    expect(h.log).toEqual(['create', 'fetch'])
    expect(h.createdIds).toEqual([id, id])
    expect(h.updated).toEqual([])
    expect(h.rules.find((r: HappyHourRule) => r.id === id)).toMatchObject({
      is_active: false,
      updated_at: LAPTOP,
    })
    // Ciorna rămâne (inclusiv „Regulă activă imediat”), iar cardul din spate
    // arată oprirea.
    expect(screen.getByRole('dialog', { name: 'Regulă nouă' })).toBe(dlg)
    expect(name).toBeEnabled()
    expect(name).toHaveValue('Brunch')
    expect(active).toBeChecked()
    expect(screen.getByText(promotionsRo.status_off)).toBeInTheDocument()
    expect(h.toasts).toEqual([])

    // Control pozitiv: a doua salvare, deliberată, pleacă peste versiunea
    // laptopului și o suprascrie știind — tot un singur rând.
    h.log = []
    await user.click(create())
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(h.log).toEqual(['update', 'fetch'])
    expect(h.updateGuards).toEqual([LAPTOP])
    expect(h.rules.find((r: HappyHourRule) => r.id === id)).toMatchObject({ is_active: true })
    expect(h.rules.filter((r: HappyHourRule) => r.name === 'Brunch')).toHaveLength(1)
    expect(h.toasts).toEqual([])
  })

  it('HHM33 crearea fără răspuns cu încercări diferite, peste un rând schimbat pe alt dispozitiv: conflict, nu „salvat”; cu încercări identice, salvat', async () => {
    const { user, dlg } = await openNew()
    await user.type(within(dlg).getByLabelText('Nume *'), 'Brunch')
    const value = within(dlg).getByLabelText('Valoarea reducerii')
    const create = () => within(dlg).getByRole('button', { name: 'Creează regulă' })
    // Alt dispozitiv OPREȘTE regula: alt `updated_at`.
    const stopElsewhere = (ruleId: string, stamp: string) => {
      h.rules = h.rules.map((r: HappyHourRule) =>
        r.id === ruleId ? { ...r, is_active: false, updated_at: stamp } : r,
      )
    }

    // Prima încercare (20%, toate produsele) se comite, răspunsul se pierde,
    // iar lista de verificare pică: „nu se știe”. Apoi telefonul o oprește.
    h.loseNext = true
    h.fetchPlan = ['fail']
    await user.click(create())
    await waitFor(() =>
      expect(within(dlg).getByRole('alert').textContent).toBe(promotionsRo.err_saveUnverified),
    )
    const id = h.createdIds[0]
    const PHONE = '2026-11-28T11:30:00Z'
    stopElsewhere(id, PHONE)

    // Omul corectează la 30% și reîncearcă: cheia primară respinge INSERT-ul,
    // răspunsul se pierde și el, iar lista (reușită acum) arată rândul cu
    // valorile NICIUNEI încercări (20%, oprită). Nu se știe care a ajuns, deci
    // nu e „salvat”: conflict, ciorna rămâne, nimic scris.
    await user.clear(value)
    await user.type(value, '30')
    h.loseNext = true
    h.log = []
    await user.click(create())
    await waitFor(() =>
      expect(within(dlg).getByRole('alert').textContent).toBe(promotionsRo.err_ruleChanged),
    )
    expect(h.log).toEqual(['create', 'fetch'])
    expect(h.createdIds).toEqual([id, id])
    expect(h.created[1]).toMatchObject({ name: 'Brunch', discount_value: 30 })
    expect(h.updated).toEqual([])
    expect(h.toasts).toEqual([])
    expect(screen.getByRole('dialog', { name: 'Regulă nouă' })).toBe(dlg)
    expect(value).toBeEnabled()
    expect(value).toHaveValue('30')
    expect(h.rules.find((r: HappyHourRule) => r.id === id)).toMatchObject({
      discount_value: 20,
      is_active: false,
      updated_at: PHONE,
    })

    // A doua salvare, deliberată: pleacă peste versiunea telefonului.
    h.log = []
    await user.click(create())
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(h.log).toEqual(['update', 'fetch'])
    expect(h.updateGuards).toEqual([PHONE])
    expect(h.rules.find((r: HappyHourRule) => r.id === id)).toMatchObject({
      discount_value: 30,
      is_active: true,
    })
    expect(h.toasts).toEqual([])

    // Control: cu încercări IDENTICE, același scenariu e salvat (HHM10, pe două
    // încercări) — oricare a ajuns, a scris valorile de acum. Fără nicio
    // scriere: oprirea telefonului rămâne.
    await user.click(screen.getByRole('button', { name: 'Regulă nouă' }))
    const dlg2 = screen.getByRole('dialog', { name: 'Regulă nouă' })
    await user.type(within(dlg2).getByLabelText('Nume *'), 'Prânz')
    const create2 = () => within(dlg2).getByRole('button', { name: 'Creează regulă' })
    h.loseNext = true
    h.fetchPlan = ['fail']
    await user.click(create2())
    await waitFor(() =>
      expect(within(dlg2).getByRole('alert').textContent).toBe(promotionsRo.err_saveUnverified),
    )
    const id2 = h.createdIds[2]
    expect(id2).not.toBe(id)
    const PHONE2 = '2026-11-28T11:40:00Z'
    stopElsewhere(id2, PHONE2)
    h.loseNext = true
    h.log = []
    await user.click(create2())
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(h.log).toEqual(['create', 'fetch'])
    expect(h.createdIds).toEqual([id, id, id2, id2])
    expect(h.toasts).toEqual([['success', promotionsRo.saved_late]])
    expect(h.updated).toHaveLength(1)
    expect(h.rules.find((r: HappyHourRule) => r.id === id2)).toMatchObject({
      name: 'Prânz',
      is_active: false,
      updated_at: PHONE2,
    })
  })
})

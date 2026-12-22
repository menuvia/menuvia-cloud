# Mutarea pe Cloudflare: ghid pas cu pas

**Starea de azi:** Netlify e gazda de producție. Codul pentru Cloudflare e în repo
(directorul `cloudflare/`), dar nu e publicat nicăieri și nu primește trafic.
Nimic din ghidul ăsta nu se întâmplă singur: publicarea se pornește de mână, iar
cron-urile sunt oprite până la pasul 9.

**Ce se mută:** pagina, cele 23 de funcții și cele 6 cron-uri, într-un singur
Worker. Funcțiile rulează neschimbate, aceleași fișiere ca pe Netlify. Baza de date
rămâne în Supabase și nu se atinge.

**Cine face ce:** pașii 1–4 și 6–9 sunt ai tăi (conturi, chei, panouri, butonul de
publicare). La pasul 5 îmi dai adresa, iar eu fac PR-ul. Triajul cozilor (secțiunea 12)
se face cu câteva zile înainte de pasul 9: fără el, comutarea nu începe.

---

## 1. Contul Cloudflare (~10 min)

1. Cont nou pe https://dash.cloudflare.com/sign-up, cu autentificare în doi pași
   (My Profile, Authentication).
2. **Workers & Pages**, apoi **Plans**: treci pe **Workers Paid** (5 $ pe lună).
   Planul gratuit nu ajunge: dă 10 ms de procesor per cerere, 50 de cereri externe
   per rulare și cel mult 5 cron-uri; noi avem 6.
3. La prima intrare în Workers alegi **subdomeniul** contului. Adresa va fi
   `https://menuvia.<subdomeniul>.workers.dev`. E publică și greu de schimbat.

## 2. Adresa: workers.dev sau domeniul tău

`workers.dev` e bună pentru verificare, nu pentru clienți. Adresa ajunge în codurile
QR tipărite, în linkurile din emailuri și în Stripe, iar o mutare ulterioară lasă
QR-urile vechi pe adresa veche.

**Regula: niciun QR tipărit și niciun client plătitor pe o adresă workers.dev.**
Domeniul `.ro` nu se poate cumpăra de la Cloudflare: îl iei de la un registrar
românesc și îi muți nameserverele la Cloudflare (Add a site). Asta poți face oricând;
durează de la câteva ore la o zi.

**Prima publicare se face totuși pe adresa workers.dev.** Un domeniu se leagă de un
Worker care există deja, iar workflow-ul verifică adresa scrisă în cod: cu domeniul
scris acolo prea devreme, publicarea iese roșie degeaba. Legarea e la pasul 6,
„Domeniul propriu".

## 3. Cheia de publicare (~3 min)

My Profile, API Tokens, Create Token, **Create Custom Token**:

- Permissions: **Account, Workers Scripts, Edit**. Atât: domeniul propriu îl legi din
  panou, nu din publicare, deci cheia nu are nevoie de drepturi pe zonă.
- Account Resources: doar contul tău.

Dacă publicarea se oprește cu o eroare de drepturi, trimite-mi mesajul din jurnal: nu
adăuga drepturi la întâmplare.

Id-ul contului e în **Workers & Pages**, în dreapta (Account ID).

## 4. Secretele din GitHub (~3 min)

Repo, Settings, Environments, **production**, Environment secrets:

| Secret | Valoare |
|---|---|
| `CLOUDFLARE_API_TOKEN` | cheia de la pasul 3 |
| `CLOUDFLARE_ACCOUNT_ID` | id-ul contului |
| `VITE_SUPABASE_URL` | URL-ul proiectului Supabase de producție |
| `VITE_SUPABASE_ANON_KEY` | cheia anon |
| `VITE_SENTRY_DSN`, `VITE_VAPID_PUBLIC_KEY`, `VITE_WHATSAPP_NUMBER` | opționale, aceleași valori ca în Netlify |

Tot acolo, la **Deployment branches**, lasă doar `main`. Dacă există deja variabila de
repo `VITE_BRIDGE_DOWNLOAD_URL` (linkul installer-ului Bridge), se folosește și aici.

Fără primele două, workflow-ul de publicare se oprește singur, curat. Repo-ul și
jurnalele lui sunt publice: nicio cheie nu se scrie în fișiere, în descrieri de PR
sau în comentarii.

## 5. Adresa în cod (PR, îl fac eu)

În `cloudflare/wrangler.json` cele trei adrese (`APP_URL`, `VITE_APP_URL`, `URL`) au
acum un substituent, `https://PLACEHOLDER.invalid`. Până nu punem adresa reală,
publicarea e refuzată. Toate trei sunt mereu egale: le citesc funcții diferite.
Întâi intră adresa workers.dev; domeniul propriu, abia după ce răspunde (pasul 6).

Aceeași adresă intră și în pagină, la build. Nu există alt loc în care se scrie.

## 6. Prima publicare, cu cron-urile oprite

GitHub, **Actions**, **Deploy Cloudflare**, **Run workflow**, de pe `main`. Mereu o
rulare nouă, nu „Re-run" pe una veche: aceea ar publica din nou codul de atunci.
Workflow-ul refuză orice commit care nu mai e ultimul din `main`, deci nu uni alt PR
până nu se termină.

Workflow-ul construiește pagina, publică și verifică adresa: întâi că servește exact
versiunea tocmai publicată, apoi că `/health` răspunde cu forma corectă. Nu cere „200":
fără chei, răspunsul normal e 503 cu `"db":"down"`.

**Roșu nu înseamnă „a revenit versiunea veche".** Ce s-a întâmplat scrie pasul care a
picat:

| Pasul roșu | Ce e la vizitatori |
|---|---|
| orice pas dinaintea „Publicare" | nimic nou: n-a ajuns nimic la Cloudflare |
| „Publicare", iar „Verificare" e verde | codul nou, dar programările cron pot fi cele vechi. Repari cauza și rulezi din nou |
| „Verificare", iar „Revenire" e verde | versiunea dinainte: cea nouă ajunsese la vizitatori și răspundea greșit |
| „Verificare", iar „Revenire" e sărit | adresa nu arată versiunea nouă, deci n-am dat nimic înapoi. De obicei adresa nu duce la Worker, dar versiunea nouă poate fi activă |
| „Revenire" | versiunea nouă, stricată: revenirea n-a mers. Dai Rollback de mână (secțiunea 11). La prima publicare e normal: nu există versiune anterioară |

Ca să știi sigur: `<adresa>/cf-release.txt` arată commit-ul de la vizitatori, iar în
Cloudflare, menuvia, **Deployments** vezi versiunea activă.

La prima publicare o adresă workers.dev nouă poate avea nevoie de câteva minute. Dacă
„Verificare" iese roșu, deschizi `/cf-release.txt` după 5 minute; dacă răspunde, rulezi
workflow-ul încă o dată.

**Domeniul propriu**, după ce Worker-ul există, în ordinea asta:

1. Cloudflare, Workers & Pages, menuvia, Settings, **Domains & Routes**, Add, Custom
   domain.
2. În zona domeniului: SSL/TLS, **Edge Certificates**, pornești **Always Use HTTPS**.
   Netlify trimitea singur de la `http://` la `https://`; aici e o setare, iar nimic
   din cod nu o înlocuiește.
3. Aștepți până când `https://<domeniul>/cf-release.txt` arată același commit ca adresa
   workers.dev.
4. Abia acum PR-ul care schimbă cele trei adrese (îl fac eu), apoi Run workflow.

## 7. Cheile funcțiilor (~15 min)

Cloudflare, Workers & Pages, **menuvia**, Settings, **Variables and Secrets**, Add.

**Tipul e mereu Secret, și pentru valorile care nu sunt secrete.** O variabilă de tip
Text pusă din panou se șterge la următoarea publicare; un Secret rămâne.

Obligatorii înainte de comutare:

| Cheia | De unde o iei |
|---|---|
| `SUPABASE_URL` | Supabase, Settings, API: Project URL |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase, Settings, API: service_role |
| `SUPABASE_ANON_KEY` | Supabase, Settings, API: anon |
| `RESEND_API_KEY` | Resend, API Keys |
| `WEBHOOK_SECRET` | același șir ca în webhook-urile de bază din Supabase. NU e secretul Stripe |
| `HEALTH_DIAG_TOKEN` | același șir ca secretul cu același nume din GitHub |
| `CRON_TRIGGER_KEY` | un șir aleator nou (`openssl rand -hex 32`) |
| `AI_CONFIG_SECRET` | valoarea VECHE, dacă există clienți cu cheie AI proprie; altfel un șir aleator nou |
| `PLATFORM_OPENAI_KEY` | OpenAI, API keys |

Opționale. Fără ele, partea respectivă e pur și simplu oprită sau folosește valoarea
implicită:

| Cheia | La ce folosește |
|---|---|
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_STARTER_PRICE_ID`, `STRIPE_GROWTH_PRICE_ID`, `STRIPE_PRO_PRICE_ID`, `STRIPE_ENTERPRISE_PRICE_ID` | abonamentele. Se pun toate șase odată, **doar valorile LIVE** |
| `STRIPE_TRIAL_DAYS` | zilele de probă; lipsă înseamnă 30 |
| `STRIPE_PUBLISHABLE_KEY`, `STRIPE_CONNECT_WEBHOOK_SECRET` | plata online la masă |
| `SMSO_API_KEY`, `SMSO_SENDER` | SMS-urile |
| `SLACK_WEBHOOK_URL` | alertele în Slack |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_EMAIL` | notificările push ale personalului |
| `EMAIL_FROM`, `EMAIL_REPLY_TO`, `RECRUTARE_NOTIFY_EMAIL` | adresele de email; au valori implicite |
| `DB_SIZE_LIMIT_BYTES` | plafonul bazei, în octeți; lipsă înseamnă 500 MB |
| `CODVIA_ORDERS_OPEN` | comenzile Codvia; închise fără valoarea exactă `true` |
| `PLATFORM_ANTHROPIC_KEY`, `PLATFORM_GEMINI_KEY` | alți furnizori AI |
| `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` | rezerve pentru cheile de mai sus; nu sunt necesare |

`PLATFORM_CUSTOM_KEY` nu se pune niciodată: ar pleca la serverul AI ales de client.

**Pe Worker-ul de producție stau doar chei Stripe LIVE sau niciuna.** Cu o cheie de
test, cardul de probă ar activa abonamente fără bani.

Lista e aceeași cu `cloudflare/env-inventory.json`; un test cere ca orice variabilă
nouă citită de cod să apară și aici.

## 8. Verificarea dinaintea comutării

Pe adresa Worker-ului, cu cron-urile încă oprite:

- [ ] `/health` arată `"db":"ok"` și `"schema":"ok"`. `cron` sau `queues` pot fi
      `stale`: încă nu rulează niciun planificator.
- [ ] `/health` cu antetul `x-health-diag: <HEALTH_DIAG_TOKEN>` arată `config` cu
      valorile la care te aștepți.
- [ ] Pagina de start, un meniu public (`/m/...`) și un link adânc
      (`/dashboard`) se încarcă; `/preturi?x=1` duce la `/pricing?x=1`.
- [ ] Autentificarea merge (cere pasul 9.4 pentru adresa nouă).
- [ ] O invitație de echipă ajunge pe email, cu linkul pe adresa nouă.
- [ ] Pe domeniul propriu, `curl -I http://<domeniul>/` și
      `curl -I http://<domeniul>/health` răspund cu 301 spre `https://`. Dacă nu,
      lipsește Always Use HTTPS (pasul 6).
- [ ] `/.netlify/functions/automation-cron` răspunde 404.
- [ ] O funcție chemată fără cont (de exemplu `stripe-portal`) răspunde cu o eroare
      JSON, nu cu pagina aplicației.

## 9. Comutarea, într-o singură ședință

**Nu începe până când triajul cozilor nu e încheiat** (secțiunea 12). Anularea unor
rânduri e o migrație: trece prin PR, prin teste și prin aplicarea pe producție, deci nu
încape în ședința asta. E încheiat când migrația e aplicată și interogarea de acolo nu
mai arată niciun rând din tipurile respinse.

Ordinea contează.

1. **Cozile, din nou.** Rulează interogarea de la secțiunea 12. Baza scrie mereu în
   cozi, deci pot fi rânduri noi. Dacă vreunul e de un tip pe care nu-l vrei trimis,
   te oprești aici și amâni.
2. **Un singur planificator.** Cron-urile din Netlify nu fac nimic cât timp de acolo
   lipsește `SUPABASE_SERVICE_ROLE_KEY`, cum lipsea la scrierea ghidului. Verifică. Dacă
   a fost pusă între timp:
   - întâi mută Stripe (punctul 7): fără cheia asta, webhook-urile Stripe care ajung
     încă la Netlify primesc eroare;
   - apoi șterge cheia și republică Netlify. O variabilă schimbată ajunge la funcții
     abia la următoarea publicare.

   Pe VPS, serviciul `menuvia-functions` trebuie să fie oprit.
3. **Webhook-urile de bază din Supabase** (Database, Webhooks): la cele două,
   pentru `send-push` și `welcome-email`, SCHIMBI adresa. Nu crea altele: `welcome-email`
   n-are protecție la dubluri, deci două webhook-uri înseamnă două emailuri. Păstrează
   antetul `x-webhook-secret` și ridică timpul de așteptare la maximul permis.
4. **Supabase, Authentication, URL Configuration:** Site URL devine adresa nouă, iar
   la Redirect URLs adaugi `<adresa>/**`, păstrând-o și pe cea veche.
5. **PR-ul de comutare** (îl fac eu): `CRON_ENABLED` devine `"true"`, `HEALTH_URL`
   din health-watch arată spre adresa nouă, cheia PostHog intră în build. **Chiar
   înainte să-l unești, interogarea de la secțiunea 12 încă o dată: zero rânduri din
   tipurile respinse.** Primul tick vine în cel mult 5 minute și ia tot ce e scadent.
   Dacă apar, nu-l unești; pașii de până aici pot rămâne făcuți. Îl unești, apoi Run
   workflow la Deploy Cloudflare.
6. **După 45 de minute**, `/health` trebuie să arate `cron` și `queues` pe `ok`, iar
   în Cloudflare, la **Cron Events**, toate cele șase să apară reușite. Nu e de ajuns:
   `automation-cron` apare reușit și când o parte a lui a căzut. Caută `FAILED` în
   **Logs**, a doua zi inclusiv după 03:30, când rulează ștergerile de conturi.
7. **Stripe.** Dacă există deja endpoint-uri LIVE pe Netlify, le schimbi adresa (nu
   creezi altele) și retrimiți din Stripe livrările eșuate în ziua mutării. Dacă nu
   există, le creezi când deschizi plățile: secțiunea 10 și pasul 5 din
   `docs/GHID_FONDATOR.md`.
8. Spune-le celor care au deja cont adresa nouă: sesiunile și aplicațiile instalate
   pe telefon nu se mută.

## 10. Ce NU are voie să ruleze pe două gazde deodată

| Ce | De ce |
|---|---|
| **Endpoint-urile Stripe:** exact unul activ per funcție | Două endpoint-uri primesc același eveniment în aceeași clipă și îl procesează amândouă; emailurile de abonament nu au protecție la dubluri. Dacă există deja unul, îi schimbi adresa; creezi unul nou doar dacă nu există |
| **Planificatorul de cron:** o singură gazdă | Cozile suportă două rulări, dar `compute_health_scores` e chiar semnalul că planificatorul trăiește: cu doi, moartea unuia nu se mai vede. În plus, emailurile ar pleca cu linkuri spre gazda care a apucat rândul |
| **Webhook-urile de bază din Supabase:** câte unul per funcție | `welcome-email` ar pleca de două ori |

**Nu șterge și nu redenumi niciodată site-ul Netlify**, nici după mutare. Adresa lui e
în emailuri trimise, pe meniuri publice și în lista de redirecturi Supabase; un nume
eliberat poate fi luat de oricine.

## 11. Revenirea

| Problema | Ce faci |
|---|---|
| O publicare a stricat ceva | Cloudflare, menuvia, **Deployments**, versiunea dinainte, Rollback. Revin codul, pagina și `vars` (deci și `CRON_ENABLED`). Programările cron nu revin, iar cheile rămân cele de acum; verifică `/health` după aceea |
| Cron-urile fac pagube | Oprirea cron-urilor, mai jos |
| Vrei înapoi pe Netlify | Mai jos; ordinea contează |

**Oprirea cron-urilor.** Se face din întrerupătorul pe care îl citește codul, nu
ștergând programările: o ștergere poate ajunge peste tot abia după 15 minute, timp în
care emailurile pleacă mai departe la fiecare 5.

1. Cloudflare, menuvia, Settings, **Variables and Secrets**: `CRON_ENABLED`, Edit,
   `false`, **Deploy**. Dacă nu se poate schimba de acolo: **Deployments**, Rollback la
   o versiune dinaintea comutării (cu `CRON_ENABLED` pe `"false"`).
2. **Dovada e în Logs**, nu în panou: la următorul tick, în cel mult 5 minute, apare
   `oprit (CRON_ENABLED nu e "true")`. Până nu-l vezi, cron-urile nu sunt oprite. Un job
   deja pornit își termină treaba: cel mult 15 minute.
3. Îmi spui, iar eu fac PR-ul cu `CRON_ENABLED` înapoi pe `"false"`. Îl unești și dai
   Run workflow **înaintea oricărei alte publicări**: valoarea din panou ține doar până
   la următoarea, care pune la loc ce scrie în cod.

Ordinea ajută și dacă publicarea de la punctul 3 iese roșie: versiunea la care se
revine e cea de la punctul 1, tot cu cron-urile oprite.

**Înapoi pe Netlify**, în ordinea asta, ca să nu ruleze niciodată două planificatoare:

1. Oprești cron-urile din Cloudflare, ca mai sus, și aștepți **20 de minute** de la
   primul rând `oprit`. În Logs, fiecare tick din intervalul ăsta trebuie să fie
   `oprit`. Dacă vreunul a rulat, numeri din nou de la el.
2. Abia apoi refaci variabilele în Netlify (azi funcțiile de acolo nu au chei) și republici.
3. Muți înapoi adresele: webhook-urile de bază și Authentication din Supabase,
   endpoint-urile Stripe, dacă există.
4. `HEALTH_URL` din health-watch revine pe Netlify (PR). Altfel alarma urmărește gazda
   pe care ai părăsit-o.

Revenirea reală e deci **versiunea anterioară a Worker-ului**, nu Netlify.

## 12. Triajul cozilor, cu câteva zile înainte de comutare

Cât timp n-a rulat niciun planificator, baza a continuat să pună emailuri și SMS-uri
în coadă. Primul tick le ia pe toate. Codul închide singur emailurile care nu mai au
sens (o rezervare trecută, „ieri ai vândut…") și SMS-urile expirate. **Restul pleacă
oricât de vechi ar fi**: confirmările de anulare a abonamentului, facturile,
deconturile și anunțurile către afiliați, cererile de acces ale partenerilor,
alertele către tine, sondajele (lista întreagă: `EMAIL_NEVER_EXPIRES` din
`netlify/functions/lib/emailExpiry.js`). Codul nu poate ști ce nu mai vrei tu să trimiți.

În Supabase, SQL Editor. Interogările doar citesc:

```sql
select 'email' as coada, template_kind::text as tip, count(*) as cate,
       min(scheduled_for) as cel_mai_vechi, max(scheduled_for) as cel_mai_nou
from public.email_queue where status in ('queued', 'sending') group by template_kind
union all
select 'sms', template_kind::text, count(*), min(scheduled_for), max(scheduled_for)
from public.sms_queue where status in ('queued', 'sending') group by template_kind
order by coada, cate desc;

select status, count(*), min(created_at) from public.invoices
where status in ('queued', 'generating') group by status;
```

Pentru fiecare rând hotărăști: pleacă sau se anulează. Îmi spui, iar eu pregătesc
anularea ca migrație; nu șterge rânduri de mână, sunt și mecanismul care oprește
trimiterile duble. Migrația o aplică workflow-ul *Apply prod migrations*, care are
nevoie de secretele lui (`docs/RUNBOOK.md` 6.5); fără ele nu se aplică nimic.

**Gata** înseamnă: migrația e aplicată, iar interogările de mai sus nu mai arată niciun
rând din tipurile pe care le-ai respins. Abia atunci se poate începe secțiunea 9. Dacă
nu ai respins nimic, nu e nevoie de migrație.

## 13. Ce e dovedit și ce nu

Workflow-ul **Cloudflare Worker** pornește Worker-ul în runtime-ul Cloudflare local, la
orice schimbare a funcțiilor, și îl verifică prin `cloudflare/probe/run.mjs`.

**Dovedit acolo:** toate cele 23 de funcții se încarcă; `/health` complet, cu baza;
semnătura webhook-ului Stripe (bună și stricată); apelurile Stripe pe contul conectat;
decriptarea unei chei criptate ca pe Netlify; rezolvarea numelor pe care se bazează
filtrul adreselor AI ale clienților; textele de dată, oră și sumă în 8 variante de
limbă, identice cu Node; construirea notificărilor push;
fiecare cron pornește funcția lui și numai pe ea; corpurile peste 6 MB primesc 413; un
fișier lipsă din `/assets/` primește 404 fără cache. Nu a apărut niciun blocaj pentru
comutare.

**Nedovedit, fiindcă cere contul real.** De verificat la pasul 8 sau în primele zile:

- cron-urile chiar pornesc singure la minutele lor (local se declanșează de mână);
- o funcție merge până la capăt și când apelantul închide conexiunea (Supabase
  renunță după câteva secunde). E prevăzut în cod, dar serverul local nu transmite
  închiderea mai departe, deci proba n-ar dovedi nimic;
- Resend, Oblio, SMSO, Slack, furnizorii AI și Supabase Storage acceptă cereri de pe
  adresele Cloudflare;
- o notificare push ajunge pe un telefon (local e doar construită, nu și trimisă);
- o generare de imagine de 60 de secunde, din browser;
- un corp mult peste 6 MB primește 413 și pe rețeaua reală (local, proxy-ul de test
  pierde răspunsul; la limită merge);
- workflow-ul de publicare, cu revenirea lui automată: comenzile și condițiile sunt
  verificate în teste, dar n-a rulat încă pe un cont;
- redirectul de la `http://` la `https://` (pasul 6, setarea zonei).

## 14. Diferențe față de Netlify

- **Corpul unei cereri** peste 6 MB e refuzat cu 413.
- **Alertele Slack despre funcții căzute** nu există aici (le trimitea doar serverul
  de VPS). Erorile se văd în Cloudflare, menuvia, **Logs**, iar cron-urile căzute la
  **Cron Events**; semnalul din afară rămâne `/health`.
- **Minutele cron-urilor:** facturile Oblio rulează la :07, :22, :37, :52, iar SMS-urile
  la :03, :18, :33, :48, nu odată cu automation-cron. Pe Cloudflare, joburile pornite
  împreună ar împărți aceleași conexiuni. Frecvența e aceeași.
- **O cerere abandonată de client** mai are cel mult 30 de secunde să se termine. O
  generare de imagine de un minut, cu pagina închisă la început, se poate opri după ce
  furnizorul AI a facturat.
- **Pornirea manuală a unui cron** (`x-cron-key`) merge și cu `CRON_ENABLED` pe
  `"false"`: e o comandă explicită, nu planificatorul. Are același plafon ca pe
  programare, 5 minute, dar **ține conexiunea deschisă până vine răspunsul**: după ce o
  închizi, Cloudflare mai lasă jobul cel mult 30 de secunde, iar un lot tăiat la mijloc
  lasă în urmă rânduri luate din coadă și neterminate (la Oblio, facturi de verificat
  de mână):

  ```
  curl --max-time 320 -X POST -H "x-cron-key: $CRON_TRIGGER_KEY" \
    https://<adresa>/.netlify/functions/<numele funcției>
  ```
- **Fișierele din `/assets/`** trec prin Worker, ca unul care nu mai există să primească
  404. Altfel ar primi pagina aplicației cu permisiunea de a fi păstrată un an, iar după
  o revenire la o versiune veche unele browsere ar rămâne cu ea. Prețul: fiecare
  fișier descărcat se numără ca o rulare a Worker-ului (restul fișierelor statice nu).
  Browserul le păstrează, deci le cere o dată per versiune.
- **De la `http://` la `https://`** trimite setarea Always Use HTTPS a zonei, nu codul.
- **Analytics** (PostHog) e oprit pe Worker până la PR-ul de comutare.

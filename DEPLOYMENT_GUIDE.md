# Menuvia — Ghid complet de deployment

## Arhitectura sistemului

```
Browser (React + Vite)
    ↓ HTTPS
Netlify (hosting + serverless functions)
    ↓ SDK
Supabase (Postgres + Auth + Realtime + Storage)
    ↓ Email
Resend (invite + welcome emails)
    ↓ AI
OpenAI API — PLATFORM_OPENAI_KEY (import meniu din foto; ghidul vechi zicea greșit „Anthropic")
```

---

## 1. Supabase — setup

### 1a. Creează proiectul
- supabase.com → New project
- Regiune: **eu-central-1** (Frankfurt — latență mică pentru România)
- Salvează credențialele imediat:
  - `Project URL` → `VITE_SUPABASE_URL`
  - `anon/public key` → `VITE_SUPABASE_ANON_KEY`
  - `service_role key` → `SUPABASE_SERVICE_ROLE_KEY` (⚠️ secret, nu în client)

### 1b. Rulează migrațiile SQL

Sursa unică e directorul `supabase/migrations/`, aplicat **în ordinea numelor de
fișier** (prefix cronologic). Sunt peste 260 de migrații, cu dependențe stricte
între ele — nu sări niciuna și nu schimba ordinea.

```bash
supabase link --project-ref <project-ref>
supabase db push
```

Fără CLI, aplicarea manuală din SQL Editor înseamnă toate fișierele din
`supabase/migrations/`, în ordine lexicografică — nu doar primele.

Înainte de a împinge orice migrație nouă, rulează replay-ul complet local:

```bash
bash scripts/verify-migrations-local.sh
```

Pe producția existentă nu se aplică nimic de mână: după merge pe `main` cu CI
verde, `.github/workflows/apply-prod-migrations.yml` aplică migrațiile noi
(backup + repetiție pe o copie, apoi porțile read-only) — procedura și pauza în
`docs/RUNBOOK.md` §6.5. Pașii de mai sus sunt pentru un proiect Supabase NOU.

> Lista veche de aici (schema.sql + migration-001…008 din rădăcina supabase/)
> trimitea la copii legacy, șterse în sept 2026: erau duplicate stale ale
> primelor 44 de migrații, iar procedura acoperea 8 fișiere din 264, deci
> producea o bază incompletă. Sursa aplicată a fost mereu
> `supabase/migrations/`.

### 1c. Verifică Realtime
Migrațiile adaugă singure în publicația `supabase_realtime` tabelele `orders`,
`waiter_calls` (mig 078) și `reservations` (mig 073). Verifică în
**Dashboard → Database → Replication** că apar toate trei.

Fără ele, KitchenPage, WaiterPage și tab-ul Rezervări nu primesc update-uri live.

### 1d. Configurează Auth (opțional dar recomandat)
**Dashboard → Authentication → Email Templates**
- Personalizează template-ul de confirmare cu brandul Menuvia
- Sau dezactivează "Confirm email" pentru development rapid (Settings → Auth)

---

## 2. Resend — email transacțional

- resend.com → create API key
- Verifică domeniul tău de email (ex: menuvia.ro) pentru deliverability bună
- Salvează: `RESEND_API_KEY`

---

## 3. OpenAI — AI import meniu

- platform.openai.com → API keys → Create key
- Salvează: `PLATFORM_OPENAI_KEY` (cheia platformei; clienții pot aduce cheia lor prin
  `ai-config`, criptată cu `AI_CONFIG_SECRET`). `ANTHROPIC_API_KEY` nu mai e citită de nimic.

---

## 4. Netlify — hosting

### 4a. Conectează repo-ul
- netlify.com → Add new site → Import from Git
- Sau drag & drop folderul `dist/` după `npm run build` local

### 4b. Build settings
```
Build command:   npm run build
Publish dir:     dist
Node version:    22
```

### 4c. Environment variables
**Site settings → Environment variables → Add variable**

```
# Client (prefix VITE_ = expuse în browser)
VITE_SUPABASE_URL           = https://xxxxxxxxxxxx.supabase.co
VITE_SUPABASE_ANON_KEY      = eyJhbGciOi...
VITE_APP_URL                = https://menuvia.netlify.app  ← sau domeniu custom

# Server-only (Netlify Functions — nu sunt expuse în browser)
SUPABASE_URL                = https://xxxxxxxxxxxx.supabase.co
SUPABASE_SERVICE_ROLE_KEY   = eyJhbGciOi...
RESEND_API_KEY              = re_...
PLATFORM_OPENAI_KEY         = sk-...
AI_CONFIG_SECRET            = <openssl rand -hex 32>
STRIPE_WEBHOOK_SECRET       = whsec_...  (+ cele 4 STRIPE_*_PRICE_ID — vezi docs/VPS_RUNBOOK.md pentru lista completă)
```

⚠️ `VITE_APP_URL` trebuie să fie URL-ul final al aplicației (fără `/` la final).
  Toate QR-urile generate vor conține acest URL.

### 4d. Trigger deploy
Un push pe `main` NU publică singur (o publicare costă 15 credite din cele 300 pe
lună ale planului Free). Publicarea se cere punând `[deploy]` în TITLUL commit-ului
de pe `main` sau printr-un build hook din Netlify; intră tot ce s-a unit între timp.

---

## 5. Domeniu custom (opțional)

- Netlify → Domain management → Add custom domain
- Adaugă un record `CNAME` la DNS-ul tău
- Netlify provizionează SSL automat (Let's Encrypt)

---

## 6. Smoke test complet după deploy

Rulează acest flow în ordine:

```
[ ] 1. Sign up cu un email nou → primit email de confirmare?
[ ] 2. Confirmare email → redirect la dashboard?
[ ] 3. Onboarding → creează restaurant "Test" → salvat?
[ ] 4. Adaugă 2-3 mese în TablesManager → QR-urile se generează local?
[ ] 5. Scanează QR de pe telefon → se deschide meniul public?
[ ] 6. Plasează comandă din meniu QR → apare în KitchenPage în timp real?
[ ] 7. Avansează comanda Nou → Confirmat → Preparare → Gata în Kitchen
[ ] 8. WaiterPage vede comanda ca "Gata de servit"?
[ ] 9. Marchează comanda ca Servit → Plătit (Plan 3) sau Închisă (Plan 2)
[ ] 10. Dashboard → Analytics → apar datele comenzii?
[ ] 11. Echipă → trimite invitație ospătar → primit email?
[ ] 12. Click link invitație → setează parolă → redirect la /waiter?
[ ] 13. Download PDF QR → se generează corect fără erori?
```

---

## 7. Invitare staff

1. **Dashboard → Echipă → Adaugă membru**
2. Introdu email + selectează rol (Ospătar / Bucătărie / Manager)
3. Staff primește email cu link de invitație (expiră în 7 zile)
4. Click link → setează parolă → redirect automat:
   - `kitchen` → `/kitchen`
   - `waiter` → `/waiter`
   - `manager` → `/dashboard`

---

## 8. Probleme frecvente

| Simptom | Cauză | Fix |
|---------|-------|-----|
| Build pică cu `Cannot find module 'qrcode'` | `node_modules` nu e instalat | `npm install` |
| KitchenPage nu primește comenzi live | `orders` lipsește din publicația Realtime | Verifică Supabase → Replication (pasul 1c) |
| Invitație dă eroare după creare cont | Email confirmation activ | Dezactivează în Supabase Auth Settings sau gestionează flow-ul |
| QR-urile nu se scanează | `VITE_APP_URL` greșit | Setează URL-ul exact al aplicației deploy-uite |
| Manager vede onboarding în loc de dashboard | Vechi useRestaurants fără membership join | Asigură-te că ai versiunea v1.1.0+ |
| `npm run lint` pică pe un warning | `--max-warnings 0` face orice warning blocant | Repară warning-ul; configurația e flat, în `eslint.config.js` |

---

## 9. Development local

```bash
# 1. Instalează dependențele
npm install

# 2. Copiază .env
cp .env.example .env.local
# Editează .env.local cu credențialele tale de dev Supabase

# 3. Pornește dev server
npm run dev
# → http://localhost:5173

# 4. Build și preview
npm run build
npm run preview
```

---

## 10. Structura proiectului

```
src/
├── contexts/
│   ├── AuthContext.tsx          # User auth state
│   └── RestaurantContext.tsx    # Active restaurant pentru Kitchen/Waiter
├── hooks/
│   ├── useData.ts               # Restaurants, categories, products
│   └── useOrders.ts             # Orders cu Realtime
├── pages/
│   ├── AuthPage.tsx             # Login/signup cu email confirm handling
│   ├── DashboardPage.tsx        # Owner/manager dashboard
│   ├── KitchenPage.tsx          # Kanban bucătărie (Realtime)
│   ├── WaiterPage.tsx           # View ospătar (Realtime)
│   ├── OnboardingPage.tsx       # Setup restaurant nou
│   ├── PublicMenuPage.tsx       # Meniu public /m/:slug
│   ├── QrMenuPage.tsx           # Meniu la masă /q/:token
│   └── InviteAcceptPage.tsx     # Accept invitație staff
├── components/
│   ├── AnalyticsTab.tsx         # Grafice; cifrele de bani doar pe Plan 3
│   ├── TablesManager.tsx        # Mese + QR local + PDF export
│   ├── TeamManager.tsx          # Invitații staff
│   └── WaiterEntry.tsx          # Comandă nouă din WaiterPage
└── lib/
    ├── supabase.ts              # Client Supabase
    ├── orders.ts                # Types + helpers comenzi
    └── constants.ts             # Colors, roles, config

netlify/functions/
├── ai-proxy.js                  # AI (cheia platformei sau BYO) — import meniu din foto, traduceri
├── send-invite.js               # Resend — email invitație staff
└── welcome-email.js             # Resend — email bun venit

supabase/
├── config.toml                  # Config Supabase CLI (stack local)
├── migrations/                  # SURSA UNICĂ — 260+ migrații, ordine lexicografică
├── scripts/                     # Utilitare SQL rulate manual
└── tests/                       # Testul payload-ului FiscalNet (rulat în CI)

tests/
├── sql/                         # Asserțiile SQL din CI (sql-verify.yml)
└── functions/                   # Teste node: funcțiile Netlify + clichete pe repo
```

# Jumis Architettura · Portale Web Statico

Portale web statico per **Jumis Architettura** (`jumisarchitettura.it` · arch. Norberto Colombo, Milano), sviluppato con **Astro**, font auto-ospitati, pipeline automatica immagini AVIF/WebP e rilascio continuo su **Cloudflare Pages** con controlli automatici tramite **GitHub Actions**.

---

## Struttura del repository

```text
├── .github/workflows/ci.yml      # Quality gate su PR e main (build + riservatezza + Playwright WCAG AA)
├── functions/api/contact.ts      # Cloudflare Pages Function (POST /api/contact -> Brevo/Resend UE)
├── public/                       # Favicon, site.webmanifest, robots.txt, _headers, og-cover.jpg
├── scripts/
│   └── check-confidentiality.mjs # Guardia automatica: vieta indirizzi/civici, placeholder [...] e Google Fonts esterni
├── src/
│   ├── assets/img/               # Foto master JPEG processate in AVIF/WebP da Astro Sharp
│   ├── components/               # Header, Footer, LatvianSign, BeforeAfterSlider, BlockCarousel, BarChart, EpisodePageView
│   ├── config/site.ts            # Configurazione centralizzata (contatti, calendario, LinkedIn, feature flag EN / Fuori dal cantiere)
│   ├── content/
│   │   ├── progetti/             # Schede JSON Austras koks (ak01..ak06) validate con Zod
│   │   └── episodi/              # Episodi JSON Krupītis, Velns, Mēness validati con Zod
│   ├── layouts/BaseLayout.astro  # Layout condiviso, SEO, Open Graph e Schema.org ArchitecturalFirm
│   ├── pages/                    # Route canoniche (/, /progetti/, /vale-la-spesa/, /scorciatoie/, /analisi-di-mercato/, /privacy/, /cookie/)
│   └── styles/global.css         # Design token RAL, tipografia fluida e font locali Archivo + IBM Plex Mono
└── tests/portal.spec.ts          # Test E2E link, componenti interattivi, responsive 390px e accessibilità WCAG 2.2 AA
```

*(Il pacchetto di bozza originale è archiviato localmente in `design-package/` ed escluso da Git tramite `.gitignore`.)*

---

## Sviluppo locale

Requisiti: **Node.js ≥ 22 LTS** (`.nvmrc`).

```bash
npm install
npm run dev          # Server locale su http://localhost:4321
npm run build        # astro check + astro build + verifica regole di riservatezza
npm run test:e2e     # Suite Playwright (link, slider/carosello, WCAG 2.2 AA)
npm run preview:cf   # Emulazione locale Cloudflare Pages + /api/contact
```

---

## Come aggiornare contenuti e impostazioni

1. **Attivare link esterni o sezioni in sospeso**: modificare [`src/config/site.ts`](src/config/site.ts) (`bookingCalendarUrl`, `linkedinUrl`, `projectsIntroStat`, `architectTitle`, `features.showFuoriDalCantiere`, `features.enableEnglish`).
2. **Pubblicare una scheda progetto (*Austras koks*)**:
   - Aggiungere le foto in `src/assets/img/`.
   - Aprire il relativo file in `src/content/progetti/` (es. `ak01-il-terrazzo-di-corte.json`), impostare `"status": "published"` e compilare l'oggetto `"detail"` seguendo il modello di `ak02-la-finestra-ovale.json`.
3. **Pubblicare un nuovo episodio (*Krupītis*, *Velns*, *Mēness*)**:
   - Creare un file JSON in `src/content/episodi/` con `"status": "published"` e l'elenco modulare `"sections"`.
4. **Regole di riservatezza (verificate automaticamente in CI)**:
   - Mai inserire vie, numeri civici o nomi di committenti (solo il quartiere/zona, es. `Centro storico, Milano`).
   - Accreditare sempre `Eleonora Stevani` nelle schede fotografiche dei progetti pubblicati.
   - Etichettare ogni render non realizzato con `RENDER · NON REALIZZATO`.
   - Sostituire `src/assets/img/ritratto.jpg` (attualmente `250×250 px`) con uno scatto ad alta risoluzione (`≥ 800×800 px`) prima del lancio definitivo.

---

## Configurazione Cloudflare Pages & Dominio `.it`

1. **Dominio e Casella Email**: registrare `jumisarchitettura.it` con casella `info@jumisarchitettura.it` presso un registrar europeo/italiano accreditato NIC (es. Infomaniak, Seeweb, Register.it, Aruba) e puntare i DNS a Cloudflare.
2. **Cloudflare Pages (integrazione Git nativa)**:
   - Collegare il repository GitHub privato a **Cloudflare Dashboard → Workers & Pages → Create → Pages → Connect to Git**.
   - **Production branch**: `main`
   - **Build command**: `npm run build`
   - **Build output directory**: `dist`
   - **Environment variables**:
     - `NODE_VERSION` = `22`
     - `BREVO_API_KEY` (consigliato, data center UE Parigi, piano gratuito 300 email/giorno) *oppure* `RESEND_API_KEY` (regione UE Irlanda)
     - `CONTACT_TO_EMAIL` = `info@jumisarchitettura.it`
     - `CONTACT_FROM_EMAIL` = `noreply@jumisarchitettura.it` (verificare record SPF/DKIM sul DNS Cloudflare)
3. **Branch Protection su GitHub**: impostare il job `Build, Confidentiality Policy & E2E A11y` come *Required status check* sul branch `main`.

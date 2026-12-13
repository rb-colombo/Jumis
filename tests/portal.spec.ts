import fs from 'node:fs';
import path from 'node:path';
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const ALL_ROUTES = [
  '/',
  '/progetti/',
  '/progetti/la-finestra-ovale/',
  '/vale-la-spesa/',
  '/vale-la-spesa/serramenti-nuovi/',
  '/scorciatoie/',
  '/scorciatoie/serramenti-dal-cugino/',
  '/analisi-di-mercato/',
  '/analisi-di-mercato/milano-e-cara/',
  '/privacy/',
  '/cookie/',
];

test.describe('Jumis Architettura Static Portal', () => {
  for (const route of ALL_ROUTES) {
    test(`renders ${route} with valid metadata, internal links, and WCAG 2.2 AA compliance`, async ({
      page,
      request,
    }) => {
      const response = await page.goto(route);
      expect(response?.status()).toBe(200);

      await expect(page.locator('main#main')).toBeVisible();
      await expect(page.locator('main#main')).toHaveAttribute('tabindex', '-1');
      await expect(page).toHaveTitle(/Jumis Architettura/);

      const metaDesc = await page
        .locator('meta[name="description"]')
        .getAttribute('content');
      expect(metaDesc?.length).toBeGreaterThan(30);

      // Phase 1 Italian-only: hreflang non deve essere emesso finché enableEnglish è false
      await expect(page.locator('link[rel="alternate"][hreflang]')).toHaveCount(0);
      await expect(page.locator('link[rel="canonical"]')).toHaveCount(1);

      // Font WOFF2 critici precaricati con crossorigin
      await expect(
        page.locator('link[rel="preload"][as="font"][type="font/woff2"][crossorigin]')
      ).toHaveCount(2);

      // Nessun link morto "#" e verifica 200 su tutti i link interni della pagina
      const hrefs = await page
        .locator('a[href]')
        .evaluateAll((els) => els.map((el) => el.getAttribute('href') || ''));

      const internalPaths = new Set<string>();
      for (const href of hrefs) {
        expect(href).not.toBe('#');
        if (href.startsWith('/')) {
          const cleanPath = href.split('#')[0];
          if (cleanPath) internalPaths.add(cleanPath);
        }
      }

      for (const p of internalPaths) {
        const res = await request.get(p);
        expect(res.status(), `Internal link ${p} on ${route}`).toBe(200);
      }

      // Scansione accessibilità WCAG 2.2 AA + Best Practices (landmarks, heading order, link name)
      const a11y = await new AxeBuilder({ page })
        .withTags([
          'wcag2a',
          'wcag2aa',
          'wcag21a',
          'wcag21aa',
          'wcag22aa',
          'best-practice',
        ])
        .analyze();

      expect(a11y.violations).toEqual([]);
    });
  }

  test('renders /404.html with noindex, suppressed canonical/hreflang, and WCAG 2.2 AA + best-practice compliance', async ({
    page,
  }) => {
    await page.goto('/404.html');
    await expect(page.locator('main#main')).toBeVisible();
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute(
      'content',
      'noindex, nofollow'
    );
    await expect(page.locator('link[rel="canonical"]')).toHaveCount(0);
    await expect(page.locator('link[rel="alternate"][hreflang]')).toHaveCount(0);
    await expect(page.locator('meta[property="og:url"]')).toHaveCount(0);

    const a11y = await new AxeBuilder({ page })
      .withTags([
        'wcag2a',
        'wcag2aa',
        'wcag21a',
        'wcag21aa',
        'wcag22aa',
        'best-practice',
      ])
      .analyze();

    expect(a11y.violations).toEqual([]);
  });

  test('interactive widgets work on /progetti/la-finestra-ovale/ (desktop & mobile)', async ({
    page,
  }) => {
    await page.goto('/progetti/la-finestra-ovale/');

    // 1. Slider Prima/Dopo e cambio coppia di foto
    const pairsWidget = page.locator('[data-ba-widget="pairs"]');
    const desc = pairsWidget.locator('[data-ba-desc]');
    await expect(desc).toContainText('La finestra ovale era nascosta');

    // Verifica sorgenti responsive AVIF + WebP nel BeforeAfterSlider
    await expect(
      pairsWidget.locator('source[type="image/avif"]')
    ).toHaveCount(2);
    await expect(
      pairsWidget.locator('source[type="image/webp"]')
    ).toHaveCount(2);

    const tabInfilata = pairsWidget.getByRole('button', { name: "L'INFILATA" });
    await tabInfilata.click();
    await expect(tabInfilata).toHaveAttribute('aria-pressed', 'true');
    await expect(desc).toContainText('Cinque grandi stanze una dentro');

    // Range input aggiorna clip-path e aria-valuetext
    const range = pairsWidget.locator('[data-ba-range]');
    await range.fill('25');
    await range.dispatchEvent('input');
    const clip = await pairsWidget
      .locator('[data-ba-pre]')
      .evaluate((el) => (el as HTMLElement).style.clipPath);
    expect(clip).toContain('75%');
    await expect(range).toHaveAttribute('aria-valuetext', /25%.*75% dopo/);

    // 2. Toggle pianta Prima vs Demolizioni e costruzioni: preserva posizione slider e contrasto divisore scuro
    const planWidget = page.locator('[data-ba-widget="plan"]');
    const planDividerBg = await planWidget
      .locator('.ba-divider')
      .evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(planDividerBg).toBe('rgb(26, 26, 24)');

    const planRange = planWidget.locator('[data-ba-range]');
    await planRange.fill('35');
    await planRange.dispatchEvent('input');

    const planDemoBtn = planWidget.getByRole('button', {
      name: 'DEMOLIZIONI E COSTRUZIONI',
    });
    await planDemoBtn.click();
    await expect(planWidget.locator('[data-ba-left-label]')).toHaveText(
      '← DEMOLIZIONI E COSTRUZIONI'
    );
    await expect(planRange).toHaveValue('35');
    await expect(planRange).toHaveAttribute(
      'aria-valuetext',
      '35% demolizioni e costruzioni, 65% dopo'
    );

    // 3. Carosello "Tre Milano" con CSS scroll-snap nativo, pulsanti di confine e annuncio live dopo lo scroll
    const carousel = page.locator('[data-block-carousel]');
    const track = carousel.locator('[data-carousel-track]');
    const snapType = await track.evaluate(
      (el) => getComputedStyle(el).scrollSnapType
    );
    expect(snapType).toContain('mandatory');

    const prevBtn = carousel.getByRole('button', { name: 'Blocco precedente' });
    const nextBtn = carousel.getByRole('button', { name: 'Blocco successivo' });
    const counter = carousel.locator('[data-carousel-count]');
    const liveStatus = carousel.locator('[data-carousel-status]');

    await expect(counter).toHaveText('01 / 03');
    await expect(prevBtn).toBeDisabled();
    await expect(nextBtn).toBeEnabled();
    await expect(liveStatus).toHaveText('');

    await nextBtn.focus();
    await nextBtn.click();
    await expect(counter).toHaveText('02 / 03');
    await expect(prevBtn).toBeEnabled();
    await expect(liveStatus).toContainText('2 di 3');

    await nextBtn.focus();
    await nextBtn.click();
    await expect(counter).toHaveText('03 / 03');
    await expect(nextBtn).toBeDisabled();
    // Quando "Blocco successivo" si disabilita mentre ha il focus, il focus passa a "Blocco precedente"
    await expect(prevBtn).toBeFocused();
    await expect(liveStatus).toContainText('3 di 3');

    // 4. Progetto successivo non pubblicato reso come <span> non cliccabile
    const projectNav = page.locator('nav.episode-nav');
    await expect(projectNav.locator('span', { hasText: 'PROSSIMAMENTE' })).toBeVisible();

    // 5. Verifica layout responsive mobile (390px) senza overflow orizzontale del documento
    await page.setViewportSize({ width: 390, height: 844 });
    const hasHorizontalOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth
    );
    expect(hasHorizontalOverflow).toBe(false);
  });

  test('WCAG 1.4.10 Reflow at 320px/360px, WCAG 1.4.4 200% text scale, and WCAG 1.4.12 Text Spacing across all 12 routes without clipping or overflow', async ({
    page,
  }) => {
    const allTwelveRoutes = [...ALL_ROUTES, '/404.html'];

    for (const width of [320, 360]) {
      await page.setViewportSize({ width, height: 800 });
      for (const route of allTwelveRoutes) {
        await page.goto(route);
        const check = await page.evaluate(() => {
          const overflow =
            document.documentElement.scrollWidth > window.innerWidth;
          const clippedBars: string[] = [];
          document.querySelectorAll('.bar-chart').forEach((chart) => {
            const cRect = chart.getBoundingClientRect();
            chart.querySelectorAll('.bar-chart__val').forEach((val) => {
              const vRect = val.getBoundingClientRect();
              if (vRect.right > cRect.right + 1) {
                clippedBars.push(val.textContent?.trim() || '');
              }
            });
          });
          return { overflow, clippedBars };
        });
        expect(
          check.overflow,
          `Horizontal overflow on ${route} at ${width}px`
        ).toBe(false);
        expect(
          check.clippedBars,
          `BarChart label clip on ${route} at ${width}px`
        ).toEqual([]);
      }
    }

    // Verifica simmetria margini su /progetti/ a 360px (nessun collasso del gutter destro)
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto('/progetti/');
    const gutters = await page.evaluate(() => {
      const card = document.querySelector(
        'main section:nth-of-type(2) a, main section:nth-of-type(2) article'
      );
      if (!card) return null;
      const rect = card.getBoundingClientRect();
      return {
        left: Math.round(rect.left),
        right: Math.round(window.innerWidth - rect.right),
      };
    });
    expect(gutters).toEqual({ left: 20, right: 20 });

    // Verifica zoom tipografico al 200% (32px) + WCAG 1.4.12 Text Spacing su tutte le 12 route
    for (const width of [1280, 640]) {
      await page.setViewportSize({ width, height: 900 });
      for (const route of allTwelveRoutes) {
        await page.goto(route);
        await page.addStyleTag({
          content: `
            html { font-size: 32px !important; }
            * {
              line-height: 1.5 !important;
              letter-spacing: 0.12em !important;
              word-spacing: 0.16em !important;
            }
          `,
        });
        const zoomCheck = await page.evaluate(() => {
          const overflow =
            document.documentElement.scrollWidth > window.innerWidth;
          const clippedBars: string[] = [];
          document.querySelectorAll('.bar-chart').forEach((chart) => {
            const cRect = chart.getBoundingClientRect();
            chart.querySelectorAll('.bar-chart__val').forEach((val) => {
              const vRect = val.getBoundingClientRect();
              if (vRect.right > cRect.right + 1) {
                clippedBars.push(val.textContent?.trim() || '');
              }
            });
          });
          return { overflow, clippedBars };
        });
        expect(
          zoomCheck.overflow,
          `200% zoom + 1.4.12 overflow on ${route} at ${width}px`
        ).toBe(false);
        expect(
          zoomCheck.clippedBars,
          `200% zoom + 1.4.12 BarChart clip on ${route} at ${width}px`
        ).toEqual([]);
      }
    }
  });

  test('home contact form enforces required fields, aria-invalid sync, live region, and honeypot field is hidden', async ({
    page,
  }) => {
    await page.goto('/');
    const form = page.locator('#contact-form');
    await expect(form).toBeVisible();

    const nome = form.locator('input[name="nome"]');
    const email = form.locator('input[name="email"]');
    const tel = form.locator('input[name="telefono"]');
    const msg = form.locator('textarea[name="messaggio"]');
    const privacy = form.locator('input[name="privacy"]');

    await expect(nome).toHaveAttribute('required', '');
    await expect(email).toHaveAttribute('required', '');
    await expect(msg).toHaveAttribute('required', '');
    await expect(privacy).toHaveAttribute('required', '');
    await expect(form.locator('input[name="website"]')).toHaveAttribute(
      'tabindex',
      '-1'
    );

    // Stato iniziale aria-invalid="false" e attributi mobile/autofill
    await expect(nome).toHaveAttribute('aria-invalid', 'false');
    await expect(email).toHaveAttribute('aria-invalid', 'false');
    await expect(email).toHaveAttribute('autocapitalize', 'none');
    await expect(tel).toHaveAttribute('inputmode', 'tel');
    await expect(form.locator('label[for="cf-tel"]')).toContainText('(opzionale)');

    // WCAG 2.5.8 Target Size Minimum (>= 24x24 CSS px) sulla checkbox privacy
    const checkboxBox = await privacy.boundingBox();
    expect(checkboxBox?.width).toBeGreaterThanOrEqual(24);
    expect(checkboxBox?.height).toBeGreaterThanOrEqual(24);

    // Interazione con valore non valido sincronizza aria-invalid="true", aria-describedby e annuncio live ritardato
    await email.fill('non-una-email');
    await email.blur();
    await expect(email).toHaveAttribute('aria-invalid', 'true');
    await expect(email).toHaveAttribute('aria-describedby', 'cf-email-err');
    await expect(page.locator('#contact-field-announcer')).toContainText(
      'EMAIL: Inserisci un indirizzo email valido.'
    );

    // Correzione durante la digitazione ripristina aria-invalid="false" e svuota l'annuncio d'errore
    await email.fill('architetto@example.it');
    await expect(email).toHaveAttribute('aria-invalid', 'false');
    await expect(page.locator('#contact-field-announcer')).toHaveText('');

    // Whitespace-only su nome bloccato lato client senza inviare POST di rete
    let posted = false;
    await page.route('**/api/contact', async (route) => {
      posted = true;
      await route.abort();
    });
    await nome.fill('   ');
    await msg.fill('Vorrei ristrutturare un appartamento a Milano.');
    await privacy.check();
    await form.locator('button[type="submit"]').click();
    expect(posted).toBe(false);
    await expect(nome).toHaveAttribute('aria-invalid', 'true');
    await page.unroute('**/api/contact');

    // Live region #contact-status sempre presente nel DOM senza attributo hidden
    const status = page.locator('#contact-status');
    await expect(status).not.toHaveAttribute('hidden', '');

    // Verifica feedback da redirect non-JS (?contatto=inviato#contatti)
    await page.goto('/?contatto=inviato#contatti');
    await expect(page.locator('#contact-status')).toContainText(
      'Richiesta inviata'
    );
  });

  test('Schema.org founder jobTitle, disambiguated source links, and per-page OG images are emitted accurately', async ({
    page,
  }) => {
    await page.goto('/progetti/la-finestra-ovale/');
    const ogProject = await page
      .locator('meta[property="og:image"]')
      .getAttribute('content');
    expect(ogProject).toMatch(/\/_astro\/.*\.jpg$/);

    const jsonLdRaw = await page
      .locator('script[type="application/ld+json"]')
      .textContent();
    const schemas = JSON.parse(jsonLdRaw || '[]');
    expect(schemas[0].founder.jobTitle).toBe('Architetto');

    await page.goto('/analisi-di-mercato/milano-e-cara/');
    const ogEpisode = await page
      .locator('meta[property="og:image"]')
      .getAttribute('content');
    expect(ogEpisode).toMatch(/\/_astro\/.*\.jpg$/);

    // Link alle fonti disambiguati per screen reader
    const sourceLinkNames = await page
      .locator('ol li a')
      .evaluateAll((els) => els.map((el) => (el.textContent || '').trim()));
    expect(sourceLinkNames.length).toBeGreaterThan(3);
    expect(new Set(sourceLinkNames).size).toBe(sourceLinkNames.length);
  });

  test('CSP from public/_headers permits optional Cloudflare Web Analytics beacon without violations', async ({
    page,
  }) => {
    const headersTxt = fs.readFileSync(
      path.resolve('public/_headers'),
      'utf8'
    );
    const cspMatch = headersTxt.match(/Content-Security-Policy:\s*(.+)/i);
    expect(cspMatch).not.toBeNull();
    const cspValue = cspMatch![1].trim();

    let rumReceived = false;
    await page.route('**/', async (route) => {
      const resp = await route.fetch();
      const html = await resp.text();
      const withBeacon = html.replace(
        '</body>',
        '<script defer src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon=\'{"token":"0123456789abcdef0123456789abcdef"}\'></script></body>'
      );
      await route.fulfill({
        status: 200,
        headers: {
          ...resp.headers(),
          'content-security-policy': cspValue,
          'content-type': 'text/html; charset=utf-8',
        },
        body: withBeacon,
      });
    });

    await page.route(
      'https://static.cloudflareinsights.com/beacon.min.js',
      async (route) => {
        await route.fulfill({
          status: 200,
          headers: { 'content-type': 'application/javascript; charset=utf-8' },
          body: "fetch('https://cloudflareinsights.com/cdn-cgi/rum', { method: 'POST', body: '{}' });",
        });
      }
    );

    await page.route(
      'https://cloudflareinsights.com/cdn-cgi/rum',
      async (route) => {
        rumReceived = true;
        await route.fulfill({
          status: 204,
          headers: { 'access-control-allow-origin': '*' },
        });
      }
    );

    const violations: string[] = [];
    await page.addInitScript(() => {
      document.addEventListener('securitypolicyviolation', (e) => {
        (window as unknown as { __cspViolations: string[] }).__cspViolations =
          (window as unknown as { __cspViolations?: string[] })
            .__cspViolations || [];
        (
          window as unknown as { __cspViolations: string[] }
        ).__cspViolations.push(`${e.violatedDirective}:${e.blockedURI}`);
      });
    });

    await page.goto('/', { waitUntil: 'networkidle' });
    const recorded = await page.evaluate(
      () =>
        (window as unknown as { __cspViolations?: string[] }).__cspViolations ||
        []
    );
    expect(recorded).toEqual([]);
    expect(rumReceived).toBe(true);
    violations.push(...recorded);
    expect(violations).toEqual([]);
  });
});

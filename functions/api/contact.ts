/// <reference types="@cloudflare/workers-types" />

declare global {
  interface CacheStorage {
    readonly default?: Cache;
  }
}

export interface ContactEnv {
  BREVO_API_KEY?: string;
  RESEND_API_KEY?: string;
  CONTACT_TO_EMAIL?: string;
  CONTACT_FROM_EMAIL?: string;
  CONTACT_FROM_NAME?: string;
  ALLOWED_ORIGIN?: string;
}

const MAX_BODY_BYTES = 32_768;
const UPSTREAM_TIMEOUT_MS = 8_000;
const RATE_LIMIT_WINDOW_SECONDS = 600; // 10 minuti
const RATE_LIMIT_MAX_REQUESTS = 3;
const RATE_LIMIT_MAX_ATTEMPTS = 12;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

const SECURITY_HEADERS: Record<string, string> = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
  Vary: 'Origin, Sec-Fetch-Site, Accept',
};

type ContactStatusCode =
  | 'inviato'
  | 'campi'
  | 'troppo-grande'
  | 'origine'
  | 'limite'
  | 'errore'
  | 'non-attivo';

class BodyTooLargeError extends Error {
  constructor() {
    super('Richiesta troppo grande.');
  }
}

export function jsonResponse(
  body: Record<string, unknown>,
  status = 200,
  extraHeaders?: Record<string, string>
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...SECURITY_HEADERS,
      'Content-Type': 'application/json; charset=utf-8',
      ...extraHeaders,
    },
  });
}

function wantsHtmlFallback(request: Request): boolean {
  const accept = (request.headers.get('accept') || '').toLowerCase();
  return accept.includes('text/html') && !accept.includes('application/json');
}

function respondContact(
  request: Request,
  options: {
    ok: boolean;
    status: number;
    text: string;
    code: ContactStatusCode;
  }
): Response {
  if (wantsHtmlFallback(request)) {
    const target = new URL('/', request.url);
    target.searchParams.set('contatto', options.code);
    target.hash = 'contatti';
    return new Response(null, {
      status: 303,
      headers: {
        ...SECURITY_HEADERS,
        Location: target.toString(),
      },
    });
  }

  if (options.ok) {
    return jsonResponse({ ok: true, message: options.text }, options.status);
  }
  return jsonResponse({ error: options.text }, options.status);
}

export function sanitizeSingleLine(input: unknown): string {
  return String(input ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function sanitizeMultiline(input: unknown): string {
  return String(input ?? '')
    .replace(/\r\n?/g, '\n')
    .trim();
}

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

async function sha256Hex(value: string): Promise<string> {
  const data = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function readBoundedBody(
  request: Request,
  maxBytes = MAX_BODY_BYTES
): Promise<Uint8Array<ArrayBuffer>> {
  if (!request.body) {
    return new Uint8Array(0);
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new BodyTooLargeError();
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

interface EdgeRateLimitResult {
  allowed: boolean;
  commitValidatedSend: () => void;
}

async function checkEdgeRateLimit(
  ip: string,
  ctx: EventContext<ContactEnv, string, unknown>
): Promise<EdgeRateLimitResult> {
  try {
    const cache = caches.default;
    if (!cache) {
      return { allowed: true, commitValidatedSend: () => {} };
    }
    const [sendHash, attemptHash] = await Promise.all([
      sha256Hex(`jumis-contact-rl:${ip}`),
      sha256Hex(`jumis-contact-rl-attempt:${ip}`),
    ]);
    const sendKey = new Request(`https://rate-limit.jumis.internal/send/${sendHash}`, {
      method: 'GET',
    });
    const attemptKey = new Request(
      `https://rate-limit.jumis.internal/attempt/${attemptHash}`,
      { method: 'GET' }
    );

    const [cachedSend, cachedAttempt] = await Promise.all([
      cache.match(sendKey),
      cache.match(attemptKey),
    ]);
    const sendCount = cachedSend ? Number(await cachedSend.text()) || 0 : 0;
    const attemptCount = cachedAttempt ? Number(await cachedAttempt.text()) || 0 : 0;

    if (
      sendCount >= RATE_LIMIT_MAX_REQUESTS ||
      attemptCount >= RATE_LIMIT_MAX_ATTEMPTS
    ) {
      return { allowed: false, commitValidatedSend: () => {} };
    }

    const nextAttemptResponse = new Response(String(attemptCount + 1), {
      headers: {
        'Cache-Control': `public, max-age=${RATE_LIMIT_WINDOW_SECONDS}`,
      },
    });
    ctx.waitUntil(cache.put(attemptKey, nextAttemptResponse));

    let committed = false;
    const commitValidatedSend = () => {
      if (committed) return;
      committed = true;
      const nextSendResponse = new Response(String(sendCount + 1), {
        headers: {
          'Cache-Control': `public, max-age=${RATE_LIMIT_WINDOW_SECONDS}`,
        },
      });
      ctx.waitUntil(cache.put(sendKey, nextSendResponse));
    };

    return { allowed: true, commitValidatedSend };
  } catch {
    // In caso di indisponibilità della Cache API locale (es. dev), non bloccare l'utente legittimo
    return { allowed: true, commitValidatedSend: () => {} };
  }
}

export function isAuthorizedOrigin(request: Request, env: ContactEnv): boolean {
  const secFetchSite = request.headers.get('sec-fetch-site');
  if (secFetchSite && secFetchSite !== 'same-origin') {
    return false;
  }

  const origin = request.headers.get('origin');
  if (!origin || origin === 'null') {
    return false;
  }

  const requestOrigin = new URL(request.url).origin;
  if (origin === requestOrigin) {
    return true;
  }

  if (env.ALLOWED_ORIGIN && origin === env.ALLOWED_ORIGIN) {
    return true;
  }

  return false;
}

export const onRequestPost: PagesFunction<ContactEnv> = async (context) => {
  const { request, env } = context;

  // 1. Verifica rigorosa same-origin (Fetch Metadata + Origin) prima di leggere il body
  if (!isAuthorizedOrigin(request, env)) {
    return respondContact(request, {
      ok: false,
      status: 403,
      text: 'Origine non autorizzata.',
      code: 'origine',
    });
  }

  // 2. Verifica rapida Content-Length dichiarato
  const declaredLength = Number(request.headers.get('content-length') || '0');
  if (declaredLength > MAX_BODY_BYTES) {
    return respondContact(request, {
      ok: false,
      status: 413,
      text: 'Richiesta troppo grande.',
      code: 'troppo-grande',
    });
  }

  // 3. Rate limit per IP tramite Cache API prima del parsing del payload
  const clientIp = request.headers.get('CF-Connecting-IP') || 'local';
  const rateLimit = await checkEdgeRateLimit(clientIp, context);
  if (!rateLimit.allowed) {
    console.log(JSON.stringify({ event: 'contact_rate_limited' }));
    return respondContact(request, {
      ok: false,
      status: 429,
      text: 'Hai inviato troppe richieste ravvicinate. Riprova tra qualche minuto oppure scrivi a info@jumisarchitettura.it.',
      code: 'limite',
    });
  }

  // 4. Lettura bounded dello stream (protegge anche da richieste chunked prive di Content-Length)
  let rawBytes: Uint8Array<ArrayBuffer>;
  try {
    rawBytes = await readBoundedBody(request, MAX_BODY_BYTES);
  } catch (err) {
    if (err instanceof BodyTooLargeError) {
      return respondContact(request, {
        ok: false,
        status: 413,
        text: 'Richiesta troppo grande.',
        code: 'troppo-grande',
      });
    }
    return respondContact(request, {
      ok: false,
      status: 400,
      text: 'Formato dei dati non valido.',
      code: 'campi',
    });
  }

  // 5. Parsing payload (FormData o JSON) e sanificazione CR/LF sui campi a riga singola
  let nome = '';
  let email = '';
  let telefono = '';
  let messaggio = '';
  let privacy = '';
  let websiteHoneypot = '';

  const contentType = (request.headers.get('content-type') || '').toLowerCase();
  try {
    if (contentType.includes('application/json')) {
      const text = new TextDecoder().decode(rawBytes);
      const data = JSON.parse(text) as Record<string, unknown>;
      if (!data || typeof data !== 'object' || Array.isArray(data)) {
        throw new Error('Invalid JSON object');
      }
      nome = sanitizeSingleLine(data.nome);
      email = sanitizeSingleLine(data.email);
      telefono = sanitizeSingleLine(data.telefono);
      messaggio = sanitizeMultiline(data.messaggio);
      privacy = sanitizeSingleLine(data.privacy);
      websiteHoneypot = sanitizeSingleLine(data.website);
    } else {
      const replayHeaders = new Headers();
      const rawContentType = request.headers.get('content-type');
      if (rawContentType) {
        replayHeaders.set('content-type', rawContentType);
      }
      const boundedRequest = new Request(request.url, {
        method: 'POST',
        headers: replayHeaders,
        body: rawBytes,
      });
      const form = await boundedRequest.formData();
      nome = sanitizeSingleLine(form.get('nome'));
      email = sanitizeSingleLine(form.get('email'));
      telefono = sanitizeSingleLine(form.get('telefono'));
      messaggio = sanitizeMultiline(form.get('messaggio'));
      privacy = sanitizeSingleLine(form.get('privacy'));
      websiteHoneypot = sanitizeSingleLine(form.get('website'));
    }
  } catch {
    return respondContact(request, {
      ok: false,
      status: 400,
      text: 'Formato dei dati non valido.',
      code: 'campi',
    });
  }

  // 6. Honeypot anti-bot: risposta 200/303 silenziosa senza inviare email (consuma comunque la quota anti-spam)
  if (websiteHoneypot.length > 0) {
    rateLimit.commitValidatedSend();
    console.log(JSON.stringify({ event: 'contact_honeypot_blocked' }));
    return respondContact(request, {
      ok: true,
      status: 200,
      text: 'Richiesta ricevuta.',
      code: 'inviato',
    });
  }

  // 7. Validazione campi obbligatori
  if (!nome || nome.length < 2 || nome.length > 120) {
    return respondContact(request, {
      ok: false,
      status: 400,
      text: 'Inserisci nome e cognome.',
      code: 'campi',
    });
  }
  if (!email || email.length > 160 || !EMAIL_RE.test(email)) {
    return respondContact(request, {
      ok: false,
      status: 400,
      text: 'Inserisci un indirizzo email valido.',
      code: 'campi',
    });
  }
  if (telefono.length > 40) {
    return respondContact(request, {
      ok: false,
      status: 400,
      text: 'Numero di telefono non valido.',
      code: 'campi',
    });
  }
  if (!messaggio || messaggio.length < 5 || messaggio.length > 4000) {
    return respondContact(request, {
      ok: false,
      status: 400,
      text: 'Scrivi qualche dettaglio sulla tua richiesta.',
      code: 'campi',
    });
  }
  if (!privacy) {
    return respondContact(request, {
      ok: false,
      status: 400,
      text: "È necessario confermare la presa visione dell'informativa privacy.",
      code: 'campi',
    });
  }

  // 8. Registra l'invio validato nella quota stretta (3 invii / 10 min) e inoltra tramite provider UE
  rateLimit.commitValidatedSend();
  const toEmail = sanitizeSingleLine(env.CONTACT_TO_EMAIL) || 'info@jumisarchitettura.it';
  const fromEmail = sanitizeSingleLine(env.CONTACT_FROM_EMAIL) || 'noreply@jumisarchitettura.it';
  const fromName = sanitizeSingleLine(env.CONTACT_FROM_NAME) || 'Sito Jumis Architettura';
  const subject = `Nuova richiesta dal sito · ${nome}`;

  const textBody = [
    'Nuova richiesta dal modulo contatti di jumisarchitettura.it',
    '------------------------------------------------------------',
    `Nome e cognome: ${nome}`,
    `Email: ${email}`,
    `Telefono: ${telefono || 'non indicato'}`,
    `Consenso privacy: confermato`,
    '',
    'Messaggio:',
    messaggio,
  ].join('\n');

  const htmlBody = `
    <div style="font-family: sans-serif; color: #1A1A18; line-height: 1.5">
      <h2 style="margin: 0 0 16px">Nuova richiesta dal sito Jumis Architettura</h2>
      <p><strong>Nome e cognome:</strong> ${escapeHtml(nome)}<br>
      <strong>Email:</strong> ${escapeHtml(email)}<br>
      <strong>Telefono:</strong> ${escapeHtml(telefono || 'non indicato')}<br>
      <strong>Informativa privacy:</strong> confermata</p>
      <hr style="border: 0; border-top: 2px solid #1A1A18; margin: 16px 0">
      <p style="white-space: pre-wrap">${escapeHtml(messaggio)}</p>
    </div>
  `.trim();

  if (env.BREVO_API_KEY) {
    try {
      const resp = await fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'api-key': env.BREVO_API_KEY,
        },
        body: JSON.stringify({
          sender: { name: fromName, email: fromEmail },
          to: [{ email: toEmail, name: 'Jumis Architettura' }],
          replyTo: { email, name: nome },
          subject,
          textContent: textBody,
          htmlContent: htmlBody,
        }),
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      });

      if (!resp.ok) {
        console.error(
          JSON.stringify({
            event: 'contact_relay_error',
            provider: 'brevo',
            status: resp.status,
          })
        );
        return respondContact(request, {
          ok: false,
          status: 502,
          text: 'Servizio di recapito temporaneamente non disponibile. Scrivi direttamente a info@jumisarchitettura.it.',
          code: 'errore',
        });
      }

      console.log(JSON.stringify({ event: 'contact_sent', provider: 'brevo' }));
      return respondContact(request, {
        ok: true,
        status: 200,
        text: 'Richiesta inviata. Ti risponderò entro 2 giorni lavorativi.',
        code: 'inviato',
      });
    } catch (err) {
      console.error(
        JSON.stringify({
          event: 'contact_relay_exception',
          provider: 'brevo',
          error: err instanceof Error ? err.name : 'unknown',
        })
      );
      return respondContact(request, {
        ok: false,
        status: 502,
        text: 'Servizio di recapito temporaneamente non disponibile. Scrivi direttamente a info@jumisarchitettura.it.',
        code: 'errore',
      });
    }
  }

  if (env.RESEND_API_KEY) {
    try {
      const resp = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.RESEND_API_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: `${fromName} <${fromEmail}>`,
          to: [toEmail],
          reply_to: email,
          subject,
          text: textBody,
          html: htmlBody,
        }),
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      });

      if (!resp.ok) {
        console.error(
          JSON.stringify({
            event: 'contact_relay_error',
            provider: 'resend',
            status: resp.status,
          })
        );
        return respondContact(request, {
          ok: false,
          status: 502,
          text: 'Servizio di recapito temporaneamente non disponibile. Scrivi direttamente a info@jumisarchitettura.it.',
          code: 'errore',
        });
      }

      console.log(JSON.stringify({ event: 'contact_sent', provider: 'resend' }));
      return respondContact(request, {
        ok: true,
        status: 200,
        text: 'Richiesta inviata. Ti risponderò entro 2 giorni lavorativi.',
        code: 'inviato',
      });
    } catch (err) {
      console.error(
        JSON.stringify({
          event: 'contact_relay_exception',
          provider: 'resend',
          error: err instanceof Error ? err.name : 'unknown',
        })
      );
      return respondContact(request, {
        ok: false,
        status: 502,
        text: 'Servizio di recapito temporaneamente non disponibile. Scrivi direttamente a info@jumisarchitettura.it.',
        code: 'errore',
      });
    }
  }

  console.error(JSON.stringify({ event: 'contact_missing_provider_key' }));
  return respondContact(request, {
    ok: false,
    status: 503,
    text: 'Il modulo sarà attivo a breve. Nel frattempo scrivi direttamente a info@jumisarchitettura.it.',
    code: 'non-attivo',
  });
};

export const onRequest: PagesFunction<ContactEnv> = async (context) => {
  if (context.request.method === 'POST') {
    return onRequestPost(context);
  }
  return jsonResponse({ error: 'Metodo non consentito. Usa POST.' }, 405, {
    Allow: 'POST',
  });
};

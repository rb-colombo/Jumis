import { test, expect } from '@playwright/test';
import {
  onRequest,
  onRequestPost,
  sanitizeSingleLine,
  type ContactEnv,
} from '../functions/api/contact';

function createMockContext(
  request: Request,
  env: ContactEnv = {},
  waitUntilPromises: Promise<unknown>[] = []
): Parameters<typeof onRequestPost>[0] {
  return {
    request,
    env,
    params: {},
    data: {},
    functionPath: '/api/contact',
    waitUntil(promise: Promise<unknown>) {
      waitUntilPromises.push(promise);
    },
    passThroughOnException() {},
    next: async () => new Response('Not Found', { status: 404 }),
  } as unknown as Parameters<typeof onRequestPost>[0];
}

test.describe('Cloudflare Pages Function /api/contact security & resilience', () => {
  const originalFetch = globalThis.fetch;
  const originalCaches = (globalThis as unknown as { caches?: unknown }).caches;

  test.afterEach(() => {
    globalThis.fetch = originalFetch;
    if (originalCaches === undefined) {
      delete (globalThis as unknown as { caches?: unknown }).caches;
    } else {
      (globalThis as unknown as { caches?: unknown }).caches = originalCaches;
    }
  });

  test('S1: returns 405 Method Not Allowed with Allow: POST and security headers on non-POST methods', async () => {
    for (const method of ['GET', 'PUT', 'DELETE', 'OPTIONS']) {
      const req = new Request('https://jumisarchitettura.it/api/contact', {
        method,
      });
      const res = await onRequest(createMockContext(req));
      expect(res.status).toBe(405);
      expect(res.headers.get('allow')).toBe('POST');
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      expect(res.headers.get('x-frame-options')).toBe('DENY');
      expect(res.headers.get('cross-origin-resource-policy')).toBe('same-origin');
      expect(res.headers.get('vary')).toContain('Origin');
      expect(res.headers.get('vary')).toContain('Sec-Fetch-Site');
    }
  });

  test('S1: blocks cross-site *.pages.dev tenants, missing/null Origin, and cross-site Sec-Fetch-Site', async () => {
    const validBody = JSON.stringify({
      nome: 'Mario Rossi',
      email: 'mario@example.it',
      messaggio: 'Vorrei ristrutturare un bilocale a Milano.',
      privacy: 'accettata',
    });

    // 1. Attacker on another Cloudflare Pages tenant (*.pages.dev)
    const attackerPagesReq = new Request(
      'https://jumisarchitettura.it/api/contact',
      {
        method: 'POST',
        headers: {
          Origin: 'https://attacker.pages.dev',
          'Sec-Fetch-Site': 'cross-site',
          'Content-Type': 'application/json',
        },
        body: validBody,
      }
    );
    const res1 = await onRequestPost(createMockContext(attackerPagesReq));
    expect(res1.status).toBe(403);

    // 2. Attacker spoofing *.pages.dev against a real preview deployment URL
    const previewAttackReq = new Request(
      'https://pr-12.jumis-architettura.pages.dev/api/contact',
      {
        method: 'POST',
        headers: {
          Origin: 'https://evil-tenant.pages.dev',
          'Content-Type': 'application/json',
        },
        body: validBody,
      }
    );
    const res2 = await onRequestPost(createMockContext(previewAttackReq));
    expect(res2.status).toBe(403);

    // 3. Missing Origin header or literal "null" Origin
    const missingOriginReq = new Request(
      'https://jumisarchitettura.it/api/contact',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: validBody,
      }
    );
    expect((await onRequestPost(createMockContext(missingOriginReq))).status).toBe(
      403
    );

    const nullOriginReq = new Request(
      'https://jumisarchitettura.it/api/contact',
      {
        method: 'POST',
        headers: {
          Origin: 'null',
          'Content-Type': 'application/json',
        },
        body: validBody,
      }
    );
    expect((await onRequestPost(createMockContext(nullOriginReq))).status).toBe(
      403
    );

    // 4. Sec-Fetch-Site: cross-site rejected even if Origin matches
    const crossSiteFetchMetaReq = new Request(
      'https://jumisarchitettura.it/api/contact',
      {
        method: 'POST',
        headers: {
          Origin: 'https://jumisarchitettura.it',
          'Sec-Fetch-Site': 'cross-site',
          'Content-Type': 'application/json',
        },
        body: validBody,
      }
    );
    expect(
      (await onRequestPost(createMockContext(crossSiteFetchMetaReq))).status
    ).toBe(403);

    // 5. Legitimate same-origin PR preview succeeds (reaches 503 when no API key is configured)
    const legitPreviewReq = new Request(
      'https://pr-12.jumis-architettura.pages.dev/api/contact',
      {
        method: 'POST',
        headers: {
          Origin: 'https://pr-12.jumis-architettura.pages.dev',
          'Sec-Fetch-Site': 'same-origin',
          'Content-Type': 'application/json',
        },
        body: validBody,
      }
    );
    expect((await onRequestPost(createMockContext(legitPreviewReq))).status).toBe(
      503
    );
  });

  test('S3: enforces 32 KB byte cap on chunked stream bodies even without Content-Length', async () => {
    const oversizedChunk = new Uint8Array(20_000).fill(65); // 'A'
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(oversizedChunk);
        controller.enqueue(oversizedChunk); // 40,000 bytes > 32,768
        controller.close();
      },
    });

    const req = new Request('https://jumisarchitettura.it/api/contact', {
      method: 'POST',
      headers: {
        Origin: 'https://jumisarchitettura.it',
        'Sec-Fetch-Site': 'same-origin',
        'Content-Type': 'application/json',
      },
      body: stream,
      duplex: 'half',
    } as RequestInit);

    // Ensure no Content-Length header is present
    expect(req.headers.get('content-length')).toBeNull();

    const res = await onRequestPost(createMockContext(req));
    expect(res.status).toBe(413);
    const body = (await res.json()) as { error: string };
    expect(body.error).toContain('troppo grande');
  });

  test('S2 & S4: strips CR/LF from single-line fields and catches upstream fetch timeout/network errors cleanly with 502', async () => {
    expect(sanitizeSingleLine('Mario\r\nBcc: victim@example.com')).toBe(
      'Mario Bcc: victim@example.com'
    );

    let capturedPayload: Record<string, unknown> | null = null;
    globalThis.fetch = async (_input, init) => {
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      capturedPayload = JSON.parse(String(init?.body ?? '{}'));
      return new Response(JSON.stringify({ messageId: 'ok-1' }), { status: 201 });
    };

    const formData = new FormData();
    formData.set('nome', 'Giulia\r\nBianchi\t');
    formData.set('email', 'giulia@example.it');
    formData.set('telefono', '+39 02\r\n123456');
    formData.set('messaggio', 'Ristrutturazione appartamento 85 mq.\r\nSecondo piano.');
    formData.set('privacy', 'accettata');
    formData.set('website', '');

    const okReq = new Request('https://jumisarchitettura.it/api/contact', {
      method: 'POST',
      headers: {
        Origin: 'https://jumisarchitettura.it',
        'Sec-Fetch-Site': 'same-origin',
        Accept: 'application/json',
      },
      body: formData,
    });

    const okRes = await onRequestPost(
      createMockContext(okReq, { BREVO_API_KEY: 'test-brevo-key' })
    );
    expect(okRes.status).toBe(200);
    expect(capturedPayload).not.toBeNull();
    expect(String(capturedPayload!['subject'])).toBe(
      'Nuova richiesta dal sito · Giulia Bianchi'
    );
    expect(String(capturedPayload!['subject'])).not.toMatch(/[\r\n]/);

    // Simulate upstream network timeout / TLS reset on both Brevo and Resend
    globalThis.fetch = async () => {
      const err = new DOMException('The operation was aborted due to timeout', 'TimeoutError');
      throw err;
    };

    for (const env of [
      { BREVO_API_KEY: 'test-brevo-key' },
      { RESEND_API_KEY: 'test-resend-key' },
    ]) {
      const timeoutReq = new Request('https://jumisarchitettura.it/api/contact', {
        method: 'POST',
        headers: {
          Origin: 'https://jumisarchitettura.it',
          'Sec-Fetch-Site': 'same-origin',
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          nome: 'Luca Verdi',
          email: 'luca@example.it',
          messaggio: 'Richiesta sopralluogo zona Porta Romana.',
          privacy: 'accettata',
        }),
      });

      const res = await onRequestPost(createMockContext(timeoutReq, env));
      expect(res.status).toBe(502);
      const payload = (await res.json()) as { error: string };
      expect(payload.error).toContain('info@jumisarchitettura.it');
    }
  });

  test('S4 & S6: supports 303 See Other progressive enhancement for HTML form submits and rate-limits ahead of body parsing', async () => {
    // 1. Non-JS HTML form submission receives 303 See Other redirect to /?contatto=...#contatti
    const params = new URLSearchParams({
      nome: 'Anna Neri',
      email: 'anna@example.it',
      messaggio: 'Richiesta APE e pratica CILA a Milano.',
      privacy: 'accettata',
    });

    globalThis.fetch = async () =>
      new Response(JSON.stringify({ id: 'resend-1' }), { status: 200 });

    const htmlFormReq = new Request('https://jumisarchitettura.it/api/contact', {
      method: 'POST',
      headers: {
        Origin: 'https://jumisarchitettura.it',
        'Sec-Fetch-Site': 'same-origin',
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      },
      body: params.toString(),
    });

    const redirectRes = await onRequestPost(
      createMockContext(htmlFormReq, { RESEND_API_KEY: 'test-resend-key' })
    );
    expect(redirectRes.status).toBe(303);
    expect(redirectRes.headers.get('location')).toBe(
      'https://jumisarchitettura.it/?contatto=inviato#contatti'
    );

    // 2. Edge Cache API rate limiter triggers 429 on 4th request before reading stream body
    const store = new Map<string, Response>();
    (globalThis as unknown as { caches: unknown }).caches = {
      default: {
        async match(req: Request) {
          const hit = store.get(req.url);
          return hit ? hit.clone() : undefined;
        },
        async put(req: Request, res: Response) {
          store.set(req.url, res.clone());
        },
      },
    };

    const pending: Promise<unknown>[] = [];
    for (let i = 1; i <= 3; i++) {
      const r = new Request('https://jumisarchitettura.it/api/contact', {
        method: 'POST',
        headers: {
          Origin: 'https://jumisarchitettura.it',
          'Sec-Fetch-Site': 'same-origin',
          'CF-Connecting-IP': '203.0.113.42',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          nome: 'Anna Neri',
          email: 'anna@example.it',
          messaggio: 'Richiesta sopralluogo appartamento.',
          privacy: 'accettata',
        }),
      });
      const resp = await onRequestPost(
        createMockContext(r, { RESEND_API_KEY: 'test-resend-key' }, pending)
      );
      await Promise.all(pending);
      expect(resp.status).toBe(200);
    }

    const fourthStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"nome":"Test"}'));
        controller.close();
      },
    });
    const fourthReq = new Request('https://jumisarchitettura.it/api/contact', {
      method: 'POST',
      headers: {
        Origin: 'https://jumisarchitettura.it',
        'Sec-Fetch-Site': 'same-origin',
        'CF-Connecting-IP': '203.0.113.42',
        'Content-Type': 'application/json',
      },
      body: fourthStream,
      duplex: 'half',
    } as RequestInit);

    const fourthRes = await onRequestPost(
      createMockContext(fourthReq, { RESEND_API_KEY: 'test-resend-key' }, pending)
    );
    expect(fourthRes.status).toBe(429);
    expect(fourthReq.bodyUsed).toBe(false);

    // 3. No-JS user making 3 validation typos (400) is NOT locked out on their 4th valid submission
    for (let i = 1; i <= 3; i++) {
      const typoParams = new URLSearchParams({
        nome: 'A', // < 2 chars -> 400 validation error
        email: 'luca@example.it',
        messaggio: 'Richiesta sopralluogo a Milano.',
        privacy: 'accettata',
      });
      const typoReq = new Request('https://jumisarchitettura.it/api/contact', {
        method: 'POST',
        headers: {
          Origin: 'https://jumisarchitettura.it',
          'Sec-Fetch-Site': 'same-origin',
          'CF-Connecting-IP': '203.0.113.99',
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'text/html',
        },
        body: typoParams.toString(),
      });
      const typoRes = await onRequestPost(
        createMockContext(typoReq, { RESEND_API_KEY: 'test-resend-key' }, pending)
      );
      await Promise.all(pending);
      expect(typoRes.status).toBe(303);
      expect(typoRes.headers.get('location')).toContain('contatto=campi');
    }

    const validAfterTyposReq = new Request(
      'https://jumisarchitettura.it/api/contact',
      {
        method: 'POST',
        headers: {
          Origin: 'https://jumisarchitettura.it',
          'Sec-Fetch-Site': 'same-origin',
          'CF-Connecting-IP': '203.0.113.99',
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'text/html',
        },
        body: params.toString(),
      }
    );
    const validAfterTyposRes = await onRequestPost(
      createMockContext(
        validAfterTyposReq,
        { RESEND_API_KEY: 'test-resend-key' },
        pending
      )
    );
    await Promise.all(pending);
    expect(validAfterTyposRes.status).toBe(303);
    expect(validAfterTyposRes.headers.get('location')).toContain(
      'contatto=inviato'
    );
  });

  test('S3: parses multi-byte UTF-8 multipart/form-data cleanly right at the 32,768-byte ceiling and rejects 32,769 bytes', async () => {
    const encoder = new TextEncoder();
    const boundary = '----JumisBoundaryUTF8Check';
    const buildMultipart = (msg: string) => {
      const payload = [
        `--${boundary}\r\nContent-Disposition: form-data; name="nome"\r\n\r\nJānis Bērziņš\r\n`,
        `--${boundary}\r\nContent-Disposition: form-data; name="email"\r\n\r\njanis@example.it\r\n`,
        `--${boundary}\r\nContent-Disposition: form-data; name="privacy"\r\n\r\naccettata\r\n`,
        `--${boundary}\r\nContent-Disposition: form-data; name="messaggio"\r\n\r\n${msg}\r\n`,
        `--${boundary}--\r\n`,
      ].join('');
      return encoder.encode(payload);
    };

    // Exact 32,768-byte multipart body with multi-byte UTF-8 characters (messaggio <= 4000 chars, extra padding field)
    const buildPaddedMultipart = (targetBytes: number) => {
      const prefix = [
        `--${boundary}\r\nContent-Disposition: form-data; name="nome"\r\n\r\nJānis Bērziņš\r\n`,
        `--${boundary}\r\nContent-Disposition: form-data; name="email"\r\n\r\njanis@example.it\r\n`,
        `--${boundary}\r\nContent-Disposition: form-data; name="privacy"\r\n\r\naccettata\r\n`,
        `--${boundary}\r\nContent-Disposition: form-data; name="messaggio"\r\n\r\nPreventivo ristrutturazione 95 m² — budget 85.000 €\r\n`,
        `--${boundary}\r\nContent-Disposition: form-data; name="extra"\r\n\r\n`,
      ].join('');
      const suffix = `\r\n--${boundary}--\r\n`;
      const fixedBytes =
        encoder.encode(prefix).byteLength + encoder.encode(suffix).byteLength;
      const remain = targetBytes - fixedBytes;
      const euros = '€'.repeat(Math.floor(remain / 3));
      const ascii = 'x'.repeat(remain - encoder.encode(euros).byteLength);
      return encoder.encode(`${prefix}${euros}${ascii}${suffix}`);
    };

    let capturedText = '';
    globalThis.fetch = async (_input, init) => {
      const parsed = JSON.parse(String(init?.body ?? '{}'));
      capturedText = String(parsed.text ?? '');
      return new Response(JSON.stringify({ id: 'ok-utf8' }), { status: 200 });
    };

    const exact32k = buildPaddedMultipart(32_768);
    expect(exact32k.byteLength).toBe(32_768);

    const stream32k = new ReadableStream<Uint8Array>({
      start(controller) {
        // Split deliberately inside a 3-byte UTF-8 sequence boundary across chunks
        controller.enqueue(exact32k.subarray(0, 1001));
        controller.enqueue(exact32k.subarray(1001));
        controller.close();
      },
    });

    const ok32kReq = new Request('https://jumisarchitettura.it/api/contact', {
      method: 'POST',
      headers: {
        Origin: 'https://jumisarchitettura.it',
        'Sec-Fetch-Site': 'same-origin',
        'Content-Type': `multipart/form-data; boundary=${boundary}`,
      },
      body: stream32k,
      duplex: 'half',
    } as RequestInit);

    const ok32kRes = await onRequestPost(
      createMockContext(ok32kReq, { RESEND_API_KEY: 'test-resend-key' })
    );
    expect(ok32kRes.status).toBe(200);
    expect(capturedText).toContain('Jānis Bērziņš');
    expect(capturedText).toContain('85.000 €');

    // 32,769 bytes (1 byte over MAX_BODY_BYTES) without Content-Length -> 413
    const overByOne = buildPaddedMultipart(32_769);
    expect(overByOne.byteLength).toBe(32_769);
    expect(buildMultipart('ok').byteLength).toBeLessThan(32_768);

    const streamOver = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(overByOne.subarray(0, 16_000));
        controller.enqueue(overByOne.subarray(16_000));
        controller.close();
      },
    });

    const overReq = new Request('https://jumisarchitettura.it/api/contact', {
      method: 'POST',
      headers: {
        Origin: 'https://jumisarchitettura.it',
        'Sec-Fetch-Site': 'same-origin',
        'Content-Type': `multipart/form-data; boundary=${boundary}`,
      },
      body: streamOver,
      duplex: 'half',
    } as RequestInit);

    const overRes = await onRequestPost(
      createMockContext(overReq, { RESEND_API_KEY: 'test-resend-key' })
    );
    expect(overRes.status).toBe(413);
  });
});

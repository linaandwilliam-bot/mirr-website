/**
 * Mirr Virtual Try-On Worker v10
 * mirr-tryon-worker.linaandwilliam.workers.dev
 *
 * POST /          → fetch+convert garment to b64 (cached in KV), submit to
 *                   PixelAPI, return job_id
 * GET  /status    → single poll of PixelAPI job, return status + result
 * GET  /ping      → health check
 *
 * v10 changes:
 *  - PIXEL_KEY and IMGBB_KEY moved out of source code into Worker secrets
 *    (env.PIXEL_KEY / env.IMGBB_KEY). See setup steps provided separately.
 *    Note: IMGBB_KEY is not currently referenced by any code path below —
 *    it's kept as a secret binding in case imgbb upload logic is added back.
 *  - Garment image base64 is now cached in KV (env.GARMENT_CACHE) instead of
 *    being re-fetched and re-encoded from scratch on every single try-on
 *    request. Garment photos don't change between requests, so this removes
 *    a real, repeated chunk of latency from every "Mirror it" click.
 *
 * v12 changes (Sprint 105, 3 Dec 2026) — lock the worker before the embed:
 *  - POST requires an allowed Origin (403 otherwise). Not real security
 *    (non-browser clients can forge the header) but it stops casual and
 *    accidental use, and is where per-retailer origins will slot in.
 *  - garment_url must be https on an allowlisted image host (400 otherwise,
 *    with no fetch). Redirects must also land on an allowlisted host.
 *  - Rate limits, counted in the existing GARMENT_CACHE KV namespace (no new
 *    binding): RATE_PER_IP_HOUR per client IP per UTC hour, RATE_DAILY_CAP
 *    across everyone per UTC day. Over either → 429 with code
 *    mirr_rate_limited / mirr_daily_cap and no PixelAPI call. KV is
 *    eventually consistent, so counts are approximate under concurrency.
 *    If KV itself fails, the request is allowed (fail open) and logged.
 *  - job_id returned to the client is "<pixelapi job id>.<hmac>", signed
 *    with a key derived from PIXEL_KEY. GET /status rejects any id this
 *    worker did not issue (404), so /status is no longer an open proxy
 *    for arbitrary PixelAPI jobs. Clients treat job_id as opaque.
 *  - json() takes the request's origin explicitly (the old module-scope
 *    function read the worker-global `origin` by accident).
 */

const PIXEL_BASE = 'https://api.pixelapi.dev/v1/virtual-tryon';
const GARMENT_CACHE_TTL_SECONDS = 60 * 60 * 24 * 30; // 30 days

const ALLOWED_ORIGINS = ['https://www.trymirr.com', 'https://trymirr.com'];
function CORS(origin) {
  const allow = ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];
  return {
  'Access-Control-Allow-Origin':  allow,
  'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Content-Type': 'application/json',
  };
}

// Hosts garment images may come from: the site itself, the example store's
// Unsplash images, and IMGBB (where brand submissions upload their photos).
const GARMENT_HOSTS = ['www.trymirr.com', 'trymirr.com', 'images.unsplash.com', 'i.ibb.co'];
const RATE_PER_IP_HOUR = 10;   // a shopper trying several sizes stays well under this
const RATE_DAILY_CAP   = 300;  // ~US$3/day of PixelAPI credits at most; raise with the plan

function garmentHostAllowed(u) {
  try {
    const x = new URL(u);
    return x.protocol === 'https:' && GARMENT_HOSTS.includes(x.hostname);
  } catch (e) { return false; }
}

// HMAC-SHA256 over the PixelAPI job id, keyed by a value derived from
// PIXEL_KEY (already a secret, so no new secret to set up). Hex, 32 chars.
async function signJob(jobId, env) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode('mirr-job-v1:' + env.PIXEL_KEY),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(String(jobId))));
  return Array.from(sig.slice(0, 16)).map(b => b.toString(16).padStart(2, '0')).join('');
}

// Returns the PixelAPI job id if `token` is one this worker issued, else null.
async function verifyJob(token, env) {
  const i = token.lastIndexOf('.');
  if (i <= 0) return null;
  const jobId = token.slice(0, i), sig = token.slice(i + 1);
  const expect = await signJob(jobId, env);
  if (sig.length !== expect.length) return null;
  let diff = 0;
  for (let k = 0; k < sig.length; k++) diff |= sig.charCodeAt(k) ^ expect.charCodeAt(k);
  return diff === 0 ? jobId : null;
}

// Increments a KV counter and reports whether it was already at `limit`.
// Fails open on KV errors: a storage hiccup must not take try-on down.
async function overLimit(env, key, limit, ttl) {
  if (!env.GARMENT_CACHE) return false;
  try {
    const n = parseInt(await env.GARMENT_CACHE.get(key), 10) || 0;
    if (n >= limit) return true;
    await env.GARMENT_CACHE.put(key, String(n + 1), { expirationTtl: ttl });
    return false;
  } catch (e) {
    console.log('Rate-limit KV error (allowing request):', e.message);
    return false;
  }
}

/**
 * Returns the base64-encoded garment image, using the KV cache when
 * available. On a cache miss, fetches the image, encodes it, stores it
 * in KV for next time, and returns it.
 */
async function getGarmentB64(garmentUrl, env) {
  const cacheKey = `garment:${garmentUrl}`;

  if (env.GARMENT_CACHE) {
    try {
      const cached = await env.GARMENT_CACHE.get(cacheKey);
      if (cached) {
        console.log('Garment cache hit:', garmentUrl);
        return cached;
      }
    } catch (e) {
      // KV read failure shouldn't break the request — fall through to a fresh fetch
      console.log('KV read error (continuing without cache):', e.message);
    }
  }

  console.log('Garment cache miss, fetching:', garmentUrl);
  const gRes = await fetch(garmentUrl, { redirect: 'follow' });
  if (!gRes.ok) throw new Error(`Garment fetch ${gRes.status}`);
  if (gRes.url && !garmentHostAllowed(gRes.url)) throw new Error('Garment redirected off the allowed hosts');
  const buf = await gRes.arrayBuffer();
  const bytes = new Uint8Array(buf);

  // Use btoa with chunking to avoid stack overflow on large images
  let binary = '';
  const chunkSize = 8192;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.slice(i, i + chunkSize));
  }
  const garmentB64 = btoa(binary);
  console.log('Garment b64 length:', garmentB64.length);

  if (env.GARMENT_CACHE) {
    try {
      await env.GARMENT_CACHE.put(cacheKey, garmentB64, {
        expirationTtl: GARMENT_CACHE_TTL_SECONDS,
      });
    } catch (e) {
      // Failing to write the cache is not fatal — the request can still proceed
      console.log('KV write error (continuing):', e.message);
    }
  }

  return garmentB64;
}

export default {
  async fetch(request, env, ctx) {
    const origin = request.headers.get('Origin') || '';
    const json = (data, status = 200) =>
      new Response(JSON.stringify(data), { status, headers: CORS(origin) });
    // Request-size guard — reject clearly oversized requests before parsing.
    // Cloudflare's platform cap is not an app-level limit; this fails fast.
    const _cl = request.headers.get('content-length');
    if (_cl && parseInt(_cl, 10) > 15 * 1024 * 1024) {
      return json({ ok: false, error: 'Request too large (max 15MB).' }, 413);
    }

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS(origin) });
    }

    const url = new URL(request.url);

    // ── HEALTH CHECK ──
    if (url.pathname === '/ping') {
      return json({ status: 'ok', version: 12 });
    }

    // ── STATUS POLL ── GET /status?job=JOB_ID
    if (url.pathname === '/status') {
      const token = url.searchParams.get('job');
      if (!token) return json({ error: 'job param required' }, 400);
      const jobId = await verifyJob(token, env);
      if (!jobId) return json({ error: 'Unknown job' }, 404);

      try {
        const r = await fetch(`${PIXEL_BASE}/jobs/${jobId}`, {
          headers: { 'Authorization': `Bearer ${env.PIXEL_KEY}` },
        });
        const d = await r.json();
        console.log('Status:', jobId, d.status);

        if (d.status === 'completed') {
          console.log('Result keys:', Object.keys(d).join(', '));
          return json({
            status: 'completed',
            result_url: d.output_url || d.result_image_url || null,
            result_b64: d.result_image_b64 || null,
          });
        }
        return json({ status: d.status || 'processing' });
      } catch (e) {
        return json({ error: 'status check failed', detail: e.message }, 502);
      }
    }

    // ── SUBMIT ── POST /
    if (request.method !== 'POST') {
      return json({ error: 'Method not allowed' }, 405);
    }

    let body;
    try { body = await request.json(); }
    catch (e) { return json({ error: 'Invalid JSON' }, 400); }

    const { person_image_b64, garment_url, category = 'upperbody' } = body;

    if (!ALLOWED_ORIGINS.includes(origin)) {
      return json({ error: 'Origin not allowed', code: 'mirr_origin' }, 403);
    }
    if (!person_image_b64) return json({ error: 'person_image_b64 required' }, 400);
    if (!garment_url)      return json({ error: 'garment_url required' }, 400);
    if (!garmentHostAllowed(garment_url)) {
      return json({ error: 'Garment image host not allowed', code: 'mirr_garment_host' }, 400);
    }

    // 1. Strip data: prefix from person photo
    const personB64 = person_image_b64.includes(',')
      ? person_image_b64.split(',')[1]
      : person_image_b64;

    console.log('Person b64 length:', personB64.length);
    // Category allowlist — category is brand-controlled data (from
    // brands.json's tryon_cat field) forwarded to PixelAPI; do not pass
    // it through unvalidated.
    if (!['upperbody', 'lowerbody'].includes(category)) {
      return json({ ok: false, error: 'Invalid category.' }, 400);
    }
    // person_image_b64 size cap — the client checks dimensions but not
    // byte size, so an oversized photo can otherwise reach PixelAPI
    // unbounded. Base64 inflates ~4/3 over raw bytes.
    if (personB64.length > 15 * 1024 * 1024) {
      return json({ ok: false, error: 'Photo is too large (max ~11MB image).' }, 413);
    }

    // Rate limits — checked last, after all validation, so malformed requests
    // never spend a counter. Daily cap first: when the whole service is out of
    // budget, nobody's per-IP counter should move.
    const now = new Date().toISOString();
    const day = now.slice(0, 10), hour = now.slice(0, 13);
    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
    if (await overLimit(env, `rl:day:${day}`, RATE_DAILY_CAP, 60 * 60 * 26)) {
      return json({ error: 'Try-on is very busy today. Please try again tomorrow.', code: 'mirr_daily_cap' }, 429);
    }
    if (await overLimit(env, `rl:ip:${ip}:${hour}`, RATE_PER_IP_HOUR, 60 * 60 * 2)) {
      return json({ error: "You've run a lot of try-ons this hour. Please try again a little later.", code: 'mirr_rate_limited' }, 429);
    }

    // 2. Get garment image as base64 — cached after the first request per garment
    let garmentB64;
    try {
      garmentB64 = await getGarmentB64(garment_url, env);
    } catch (e) {
      return json({ error: 'Garment fetch failed', detail: e.message }, 502);
    }

    // 3. Submit to PixelAPI
    try {
      const payload = {
        person_image: personB64,
        garment_image: garmentB64,
        category: category,
        n_steps: 20,
        guidance_scale: 2.5,
      };

      console.log('Submitting to PixelAPI, category:', category);

      const subRes = await fetch(PIXEL_BASE, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${env.PIXEL_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      });

      const subText = await subRes.text();
      console.log('PixelAPI response:', subRes.status, subText.slice(0, 200));

      if (!subRes.ok) {
        return json({
          error: 'PixelAPI submit failed',
          status: subRes.status,
          detail: subText,
        }, 502);
      }

      const subData = JSON.parse(subText);
      console.log('Job created:', subData.job_id, '| Credits:', subData.credits_used);

      return json({
        success: true,
        job_id: subData.job_id + '.' + await signJob(subData.job_id, env),
        credits_used: subData.credits_used,
      });

    } catch (e) {
      return json({ error: 'PixelAPI error', detail: e.message }, 502);
    }
  },
};

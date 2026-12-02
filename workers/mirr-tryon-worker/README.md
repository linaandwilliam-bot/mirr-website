# mirr-tryon-worker

**Source imported 2026-08-20** — exported verbatim from the Cloudflare
dashboard (Workers & Pages → mirr-tryon-worker → Edit code) into
`worker.js`. The repo copy must match the deployment byte-for-byte: never
"tidy" it here. If the dashboard's Edit code view differs from this file,
the dashboard is the source of truth — re-export (DISASTER-RECOVERY.md §2).

**What it does:** proxies try-on jobs from brand-demo.html to PixelAPI,
with a KV cache for garment images (binding `GARMENT_CACHE`, 30-day TTL)
so repeat try-ons of the same garment skip the fetch+base64 step. This
worker IS the product's critical path.

## Endpoints (match the deployed v12 source, Sprint 105, deployed 2026-12-03 as version 33c072b7)

- `POST /` — body `{ person_image_b64, garment_url, category }` →
  `{ success: true, job_id, credits_used }` on accept. Checks, in order:
  - Origin must be one of `ALLOWED_ORIGINS` → else `403 {code:'mirr_origin'}`.
    This stops browsers and casual use. It is not real security, since
    non-browser clients can forge the header.
  - `garment_url` must be `https` on a host in `GARMENT_HOSTS` → else
    `400 {code:'mirr_garment_host'}`, with no fetch and no KV write. A
    redirect that lands off the list fails the garment fetch (502).
  - category must be `upperbody|lowerbody`, and the person image is capped
    at 15MB.
  - **Rate limits**, counted in the `GARMENT_CACHE` KV namespace (keys
    `rl:day:<UTC date>` and `rl:ip:<ip>:<UTC hour>`):
    - `RATE_DAILY_CAP` (300) across everyone per UTC day →
      `429 {code:'mirr_daily_cap'}`
    - `RATE_PER_IP_HOUR` (10) per client IP per UTC hour →
      `429 {code:'mirr_rate_limited'}`
    - KV is eventually consistent, so counts are approximate under
      concurrency.
    - If KV errors, the request is allowed (fail open) and logged.
    - Each accepted try-on costs two KV writes. The Workers free plan
      allows 1,000 KV writes a day, which comfortably covers the 300 daily
      cap. Raise the cap and the plan together.
  - Returns `502` with PixelAPI's error detail on submit failure (codes like
    `person_image_social_ui` reach the client through `detail`).
- `job_id` is `<pixelapi job id>.<32-hex HMAC>`, signed with a key derived
  from `PIXEL_KEY`. Clients treat it as opaque.
- `GET /status?job=<job_id>` — verifies the signature (`404` for any id
  this worker didn't issue), then makes a single PixelAPI poll →
  `{ status, result_url?, result_b64? }`. The client polls every 3s, max 60.
- `GET /ping` — health check, returns `{ status: 'ok', version: 12 }`.
- CORS: browser access from the production origins only
  (www.trymirr.com / trymirr.com). Responses now echo the calling allowed
  origin.

**To change the limits:** edit `RATE_PER_IP_HOUR` / `RATE_DAILY_CAP` (or
`GARMENT_HOSTS` when a brand's images live elsewhere) in the dashboard's
Edit code view, deploy, then copy the same change here.

## Fixed quirks

- Sprint 105: `json()` used to live at module scope and read the
  worker-global `origin` (the worker's own origin), so every JSON response
  pinned `Access-Control-Allow-Origin: https://www.trymirr.com`. It is now
  defined per request with the request's Origin. The header's "v10" label
  is kept for history; the v12 notes below it describe the current
  behaviour.

## Secrets and bindings (names only — never values, never in this repo)

- `PIXEL_KEY` (secret) — PixelAPI bearer token.
- `IMGBB_KEY` (secret) — bound but unreferenced by any current code path;
  kept in case imgbb upload logic returns.
- `GARMENT_CACHE` (KV namespace binding) — garment base64 cache.

## Redeploy

The deployment predates any wrangler config for this worker (dashboard-
managed). Either paste `worker.js` into the dashboard's Edit code view and
deploy, or create a minimal `wrangler.toml` IN THIS FOLDER (name, main,
compatibility_date, the `GARMENT_CACHE` KV binding) and run
`wrangler deploy` from this folder. Secrets are set separately
(`wrangler secret put PIXEL_KEY` etc.) and are never part of the source.

**Standing rule (July 2026 incident, DISASTER-RECOVERY.md §4):** wrangler
config lives INSIDE this subfolder only. Never place wrangler config at the
repo root — that is what deployed the whole site as a stale Worker.

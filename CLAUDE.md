# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Static HTML site for Mirr, an Australian virtual try-on marketplace at trymirr.com. Plain HTML/CSS/JS — no build step, no bundler, no package.json, no framework. Deployed via GitHub Pages directly from `main` (root).

## Commands

There is no build, lint, or test tooling in this repo. Workflow is:

- **Preview locally before committing** — open the HTML file(s) directly in a browser, or serve the directory (e.g. `python -m http.server`) since some pages fetch local JSON (`founding-count.json`) and `fetch()` can behave differently under `file://`.
- **Check links before every push** — run `node scripts/check-links.mjs`; it verifies every internal href/src in the HTML pages resolves to a real file and exits non-zero listing anything broken.
- **Test the fit engine before every push** — run `node scripts/fit-engine.test.mjs`; the full pre-push sequence is `node scripts/check-links.mjs && node scripts/verify.mjs && node scripts/fit-engine.test.mjs`.
- **Re-run the quality baseline after any sprint that changes page structure** — Lighthouse per the method in `docs/QUALITY-BASELINE.md`, and update that doc.
- **Verify structure before every push** — run `node scripts/verify.mjs`; it checks the site's structural invariants (design tokens defined, nav variants present, brands.json/founding-count.json valid, tokens.css + analytics beacon on every page, brand-demo's try-on flow anchors, BRAND_ALLOWLIST structure, commitment-consistency of business-day promises, JS syntax of every inline script block, and the schema shape of brands.json — name/valid tier/products — and submissions.json — ref/brand fields/valid status/products) and exits non-zero listing failures.
- **Deploy** — push to `main`; GitHub Pages publishes within ~1 minute. There is no staging environment, so pushing to `main` is effectively a live deploy.

## Architecture

### Navigation is centralized in nav.js — never hand-edit nav markup in pages
Every page includes `<div id="nav" data-variant="...">` followed by `<script src="/nav.js"></script>`. `nav.js` injects the actual `<nav>` HTML at runtime and replaces the placeholder div. There are two variants:
- `back` (default) — logo + "← Go back" link. Used on about, contact, privacy, terms, 404, submit-products, list-your-brand.
- `home` — full marketing nav with anchor links and CTAs. Used only on `index.html`.

To change any nav link, label, or CTA, edit `nav.js` only — do not add nav markup inline in a page.

### No shared stylesheet — each page owns its own `<style>` block
There's no shared CSS file; every HTML page duplicates its own `:root` design tokens and styles inline. The design system (consistent across pages, but copy-pasted, not linked) is:
- Fonts: **Playfair Display** (headings/serif accents, often italic for taglines), **Inter** (body/UI), **DM Mono** (logo wordmark, small mono labels) — loaded from Google Fonts.
- Accent color: `--sky: #7BAEC8` (hover state `--sky-lt: #A8C5D8`).
- When changing design tokens or typography, check whether the change needs to be replicated across multiple pages' inline `<style>` blocks, since there's no single source of truth.
- **Hit areas (Sprint 93.1):** standalone interactive controls (links on their own line, buttons, pills, icon buttons, summaries) have a **≥44px hit area at all viewport widths**; inline links inside running prose are exempt (WCAG's inline-text exception). Grow hit areas with padding — plus a cancelling negative margin where the layout must not shift (see nav.js). Each page's rules live in its `Sprint 93/93.1` style block; mobile-only floors also apply at ≤768px: form fields ≥16px font (stops iOS focus-zoom), visible text ≥11px.

### founding-count.json drives the founding-brands spot tracker
`founding-brands.html` fetches `/founding-count.json` (`{ filled, total }`) at runtime with `cache: 'no-store'` and renders slot progress, a progress bar, and copy ("N founding spots left at the 8% rate...") from it. Falls back to a safe default (0 filled) if the fetch fails. To update the live counter, edit `founding-count.json`; no code change is needed.

### fit-engine.js is the single source of truth for fit math
`/fit-engine.js` holds the fit engine — `FIT_EASE`, `SIZE_STEPS`, `GRADE`, `scoreCirc`, `scoreLength`, `gradeDims`, `computeFit`, `recommendSize` — as browser globals with a dual-context `module.exports` for Node. brand-demo.html loads it via `<script src="/fit-engine.js">`; the math is duplicated nowhere and must never be re-inlined (verify.mjs enforces both). Any change to it must keep `node scripts/fit-engine.test.mjs` green.

### brand-demo.html: try-on flow calls the mirr-tryon-worker
The live demo flow in `brand-demo.html` posts to a Cloudflare Worker at `https://mirr-tryon-worker.linaandwilliam.workers.dev`:
1. `POST /` with `{ person_image_b64, garment_url, category }` → returns `{ job_id }` (~5s).
2. Poll `GET /status?job=<job_id>` every 3s (up to 60 polls / 180s) until `status === 'completed'`, then read `result_url` or `result_b64`.

The worker itself lives outside this repo — this file only contains the client-side calling code.

### submit-products.html: BRAND_ALLOWLIST and submissions.json are machine-managed — never hand-edit
The `BRAND_ALLOWLIST` object (client-side email→access-code gate) is maintained by a Cloudflare Worker, not by hand. Do not manually add/remove/edit entries in that block. This gate is explicitly a "keep honest people out" check (codes are visible in the served JS), not real security. Submission photos post to IMGBB and a courtesy notification goes to Formspree (keys are inline in this page, consistent with the "not real security" model above).

The authoritative submission pipeline is the deployed Catalog Worker (`mirr-catalog-worker.linaandwilliam.workers.dev`): submit-products.html POSTs to its `/submit` endpoint, which commits the submission into `submissions.json` in this repo. `submissions.json` is Worker-managed data — do not hand-edit its structure, same rule as BRAND_ALLOWLIST.

**Caution for verification work:** do not casually POST real test data to the Worker's `/submit` during checks — every successful call creates a real commit on `main` that needs manual cleanup. Prefer probing with invalid/malformed payloads, which correctly fail validation without writing anything. If a full end-to-end write test is genuinely needed, clean up the resulting `submissions.json` entry in the same session.

### Promoting a submission into brands.json
`node scripts/promote-submission.mjs <submission-ref>` scaffolds/updates the brand's entry in `brands.json` from a `submissions.json` entry, mapping submitted flat-lay dims into the fit-engine format (`dims`/`sample_size`; `fit` is left for human judgment). The default run is a dry run that prints the proposed diff and review notes — add `--write` to apply, `--force` to overwrite an existing product. It validates against the same schema rules `verify.mjs` enforces and refuses to write anything invalid. It never touches `submissions.json` — flip the submission's status to `live` by hand (a permitted manual edit of Worker-managed data, per the review-page convention). Review the printed notes before going live: `buy_url` is always missing from submissions, and submitted dims measure the smallest stocked size while `sample_size` is set to the range's middle.

### mirr-embed.js + retailer-demo.html: the Phase-1 embed prototype (Sprint 101)
`/mirr-embed.js` is the script a retailer would paste: it renders a shadow-DOM "Try it on" button after every `[data-mirr-product]` element whose brand has approved the website and whose code matches a product and opens `/brand-demo?embed=1&brand=<slug>&product=<id>` in a full-screen overlay iframe (focus-trapped via `inert` + sentinels; closes on Escape/backdrop/button — Escape inside the iframe reaches the overlay via a `mirr-embed:close` postMessage from brand-demo's embed mode). brand-demo's embed mode is entirely additive and gated on `?embed=1` (body class `embed-mode`, chrome hidden, straight-to-detail, "Powered by Mirr" mark) — without the parameter the page must behave identically. `/retailer-demo.html` is the fictional store demonstrating it; it is in verify.mjs's `INTERNAL_TOOLS` DO-NOT-LINK set. This is a labelled **prototype** — nothing may imply the embed is available to real retailers today. Sprint 110 settled two questions, both in `brands.json`: each product has a permanent `id` (never change or reuse one) plus optional `store_ids` (the store's own codes), and each brand lists its approved websites in `embed_origins` (exact https origins). brand-demo refuses to run when framed by any other website, with or without `?embed=1`; keep that check on Mirr's side, never only in mirr-embed.js. Setup steps: `docs/RUNBOOK.md` §3b.

### Custom domain
`CNAME` pins the Pages deployment to `www.trymirr.com`; `sitemap.xml` and `robots.txt` reference the same host — keep them in sync if the domain or route list changes.

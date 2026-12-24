#!/usr/bin/env node
// verify.mjs — companion to check-links.mjs. Codifies the site's structural
// invariants so any session can check them in one command:
//
//   node scripts/verify.mjs
//
// Exits non-zero with a list of failures. Zero dependencies, no network.

import { readdirSync, readFileSync, existsSync, writeFileSync, rmSync, mkdtempSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const failures = [];
const fail = (msg) => failures.push(msg);
// Warnings surface drift worth a human look but never fail the run.
const warnings = [];
const warn = (msg) => warnings.push(msg);
const read = (f) => readFileSync(join(root, f), 'utf8');

// ── tokens.css defines the design tokens every page depends on ──
if (!existsSync(join(root, 'tokens.css'))) {
  fail('tokens.css is missing');
} else {
  const tokens = read('tokens.css');
  for (const t of ['--sky', '--ink3', '--ink4', '--sky-text', '--rose-text', '--rose-dark']) {
    if (!new RegExp(`${t}\\s*:`).test(tokens)) fail(`tokens.css: ${t} is not defined`);
  }
}

// ── nav.js defines both nav variants ──
if (!existsSync(join(root, 'nav.js'))) {
  fail('nav.js is missing');
} else {
  const nav = read('nav.js');
  if (!/back:\s*'/.test(nav)) fail('nav.js: back nav variant is not defined');
  if (!/home:\s*'/.test(nav)) fail('nav.js: home nav variant is not defined');
}

// ── brands.json: valid, at least one brand with products ──
try {
  const brands = JSON.parse(read('brands.json'));
  const slugs = Object.keys(brands);
  if (slugs.length === 0) fail('brands.json: no brands defined');
  if (!slugs.some((s) => Array.isArray(brands[s].products) && brands[s].products.length > 0)) {
    fail('brands.json: no brand has any products');
  }
} catch (e) {
  fail(`brands.json: ${e.message}`);
}

// ── founding-count.json: valid, filled <= total ──
try {
  const fc = JSON.parse(read('founding-count.json'));
  if (typeof fc.filled !== 'number' || typeof fc.total !== 'number') {
    fail('founding-count.json: filled/total must be numbers');
  } else if (fc.filled > fc.total) {
    fail(`founding-count.json: filled (${fc.filled}) exceeds total (${fc.total})`);
  }
} catch (e) {
  fail(`founding-count.json: ${e.message}`);
}

// ── Per-page checks ──
const BEACON = 'static.cloudflareinsights.com/beacon.min.js';
// new-brand.html is an internal noindex tool with deliberately no site nav —
// just the INTERNAL TOOL banner.
const NAV_EXEMPT = new Set(['new-brand.html']);

const htmlFiles = readdirSync(root).filter((f) => f.endsWith('.html'));
for (const f of htmlFiles) {
  const html = read(f);

  if (!html.includes('href="/tokens.css"')) fail(`${f}: does not link /tokens.css`);

  const hasNav = html.includes('id="nav"') || html.includes('class="mbar"') || html.includes('<nav');
  if (!hasNav && !NAV_EXEMPT.has(f)) fail(`${f}: no nav found (expected <div id="nav">, .mbar, or <nav>)`);

  const beaconCount = html.split(BEACON).length - 1;
  if (beaconCount !== 1) fail(`${f}: Cloudflare Analytics beacon appears ${beaconCount} times (expected exactly 1)`);
}

// ── Page titles: exactly one per page, unique site-wide, branded on public pages ──
// brand-demo.html's title is also set dynamically per-brand at runtime; the
// static fallback ("Apex Active — on Mirr") is what this guard checks.
// Internal tools are deliberately titled "— internal" without the brand name.
const TITLE_BRAND_EXEMPT = new Set(['new-brand.html', 'submissions-review.html']);
{
  const titleOwners = new Map();
  for (const f of htmlFiles) {
    const html = read(f);
    const titles = [...html.matchAll(/<title>([\s\S]*?)<\/title>/gi)].map((m) => m[1].trim());
    if (titles.length !== 1) {
      fail(`${f}: expected exactly one <title>, found ${titles.length}`);
      continue;
    }
    const title = titles[0];
    if (!title) {
      fail(`${f}: <title> is empty`);
      continue;
    }
    if (titleOwners.has(title)) {
      fail(`${f}: <title> "${title}" duplicates ${titleOwners.get(title)}`);
    } else {
      titleOwners.set(title, f);
    }
    if (!TITLE_BRAND_EXEMPT.has(f) && !title.includes('Mirr')) {
      fail(`${f}: public page <title> "${title}" does not contain "Mirr"`);
    }
  }
}

// ── Sprint 99: every page carries its heading-1 ──
// Zero <h1> costs the strongest on-page SEO signal and the top of the
// screen-reader outline (index and brand-demo shipped without one for 98
// sprints). Exactly one per page in source — two-state pages are allowed
// two, one per mutually-exclusive state, only one ever visible:
// submit-products (gate/form) and dashboard (content/unknown-brand).
// brand-demo's second h1 is emitted at runtime for the storefront while its
// source h1 covers the data-failure state.
{
  const H1_TWO_ALLOWED = new Set(['submit-products.html', 'dashboard.html']);
  for (const f of htmlFiles) {
    // Markup only — script blocks are stripped so a JS-templated heading
    // (brand-demo's runtime storefront h1) doesn't double-count.
    const markup = read(f).replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
    const n = (markup.match(/<h1[\s>]/g) || []).length;
    if (n === 0) fail(`${f}: no <h1> in source — every page needs its heading-1`);
    else if (n > 1 && !H1_TWO_ALLOWED.has(f)) fail(`${f}: ${n} <h1> elements in source (expected exactly 1)`);
    else if (n > 2) fail(`${f}: ${n} <h1> elements in source (even the two-state exception allows only 2)`);
  }
}

// ── Sprint 90: internal tools stay unlinked and unindexed ──
// The DO NOT LINK set, made enforceable (Sprint 86's orphan check treated
// these as deliberate orphans; this is the durable list it consults).
// Each must carry the internal banner + noindex, appear in no page's or
// nav.js's hrefs, and never enter sitemap.xml.
{
  // retailer-demo (Sprint 101) is the embed prototype's fake-store page —
  // internal by the same rule, reached only by typing the URL.
  const INTERNAL_TOOLS = ['new-brand', 'submissions-review', 'metrics', 'retailer-demo'];
  const nav = read('nav.js');
  const sitemap = existsSync(join(root, 'sitemap.xml')) ? read('sitemap.xml') : '';
  for (const slug of INTERNAL_TOOLS) {
    const page = `${slug}.html`;
    if (existsSync(join(root, page))) {
      const src = read(page);
      if (!/name="robots" content="noindex/.test(src)) fail(`${page}: internal tool is missing its noindex robots meta`);
      if (!src.includes('DO NOT LINK')) fail(`${page}: internal tool is missing its DO NOT LINK banner`);
    }
    const linkRe = new RegExp(`href="/${slug}(?:\\.html)?["#?]`);
    for (const f of htmlFiles) {
      if (f === page) continue;
      if (linkRe.test(read(f))) fail(`${f}: links to internal tool /${slug} — internal tools must stay unlinked`);
    }
    if (linkRe.test(nav)) fail(`nav.js: links to internal tool /${slug}`);
    if (sitemap.includes(`/${slug}<`)) fail(`sitemap.xml: lists internal tool /${slug}`);
  }
}

// ── brand-demo.html try-on flow regression guard ──
{
  const bd = read('brand-demo.html');
  for (const anchor of ['validatePhoto', 'startLoadingUX', 'stopLoadingUX', 'buildErrorNote', 'person_image_social_ui']) {
    if (!bd.includes(anchor)) fail(`brand-demo.html: try-on flow anchor "${anchor}" is missing`);
  }
}

// ── submit-products.html BRAND_ALLOWLIST anchor: structure intact ──
{
  const sp = read('submit-products.html');
  if (!/const BRAND_ALLOWLIST = \{[\s\S]*?\};/.test(sp)) {
    fail('submit-products.html: BRAND_ALLOWLIST block structure not found (const BRAND_ALLOWLIST = { ... };)');
  }
}

// ── Commitment consistency: business-day promises must agree per class ──
// Guards against the Sprint 18 regression class: a promise changing in some
// places but not others. Every "N business days" mention is classified by
// its surrounding text as either a PAYOUT promise or a SERVICE promise
// (contact response / go-live / account verification, which move together).
// Each class must use a single value site-wide; an unclassifiable mention
// fails so new phrasings get added to the classifier deliberately.
{
  const classify = (ctx) => {
    const c = ctx.toLowerCase();
    if (/payout|transferred to|transfers to/.test(c)) return 'payout';
    if (/in touch|reach out|in contact|live|approval|review|verified|appear/.test(c)) return 'service';
    return null;
  };
  const seen = { payout: new Map(), service: new Map() };
  for (const f of htmlFiles) {
    const html = read(f);
    for (const m of html.matchAll(/(\d+)\s*business days/gi)) {
      const ctx = html.slice(Math.max(0, m.index - 170), m.index + 40);
      const cls = classify(ctx);
      if (!cls) {
        fail(`${f}: unclassifiable "business days" mention — add its context to verify.mjs's classifier: "...${ctx.slice(-70).replace(/\s+/g, ' ').trim()}"`);
        continue;
      }
      const files = seen[cls].get(m[1]) || new Set();
      files.add(f);
      seen[cls].set(m[1], files);
    }
  }
  for (const [cls, map] of Object.entries(seen)) {
    if (map.size > 1) {
      const detail = [...map.entries()].map(([n, fs]) => `"${n} business days" in ${[...fs].join(', ')}`).join(' vs ');
      fail(`${cls} timing promise is inconsistent site-wide: ${detail}`);
    }
  }
}

// ── brands.json ↔ brand-demo consistency ──
{
  let brands = null;
  try { brands = JSON.parse(read('brands.json')); } catch { /* already failed above */ }
  const bd = read('brand-demo.html');
  const ratesMatch = bd.match(/TIER_RATES\s*=\s*\{([^}]*)\}/);
  if (!ratesMatch) {
    fail('brand-demo.html: TIER_RATES map not found');
  } else if (brands) {
    const rates = {};
    for (const m of ratesMatch[1].matchAll(/(\w+)\s*:\s*(\d+)/g)) rates[m[1]] = Number(m[2]);

    for (const [slug, b] of Object.entries(brands)) {
      // products_count must reflect the actual catalogue
      if (typeof b.products_count === 'number' && Array.isArray(b.products) && b.products_count !== b.products.length) {
        fail(`brands.json: ${slug} products_count is ${b.products_count} but products array has ${b.products.length}`);
      }
      // a tier outside TIER_RATES silently falls back to founding in the UI
      if (b.tier && !(b.tier in rates)) {
        fail(`brands.json: ${slug} tier "${b.tier}" is not in brand-demo.html's TIER_RATES (${Object.keys(rates).join('/')})`);
      }
    }

    // every hardcoded payout-share % in page copy must equal 100 - founding rate
    const expectPct = 100 - rates.founding;
    for (const f of htmlFiles) {
      const html = read(f);
      for (const m of html.matchAll(/(\d+)% (?:of every sale|goes directly|transfers to your brand)/g)) {
        if (Number(m[1]) !== expectPct) {
          fail(`${f}: payout share "${m[1]}%" disagrees with 100 - founding rate = ${expectPct}% (TIER_RATES in brand-demo.html)`);
        }
      }
    }
  }
}

// ── Schema guards: brands.json and submissions.json structural shape ──
// Both files are edited by humans or written by the Catalog Worker; these
// checks catch a malformed entry before it ships, naming the entry and field.
{
  const VALID_TIERS = ['founding', 'standard', 'premium'];
  const VALID_DIM_KEYS = ['chest', 'waist', 'hips', 'length', 'inseam'];
  const VALID_FITS = ['compression', 'fitted', 'regular', 'relaxed'];
  const VALID_SAMPLE_SIZES = ['XS', 'S', 'M', 'L', 'XL'];
  try {
    const brands = JSON.parse(read('brands.json'));
    for (const [slug, b] of Object.entries(brands)) {
      if (!b.name || typeof b.name !== 'string') fail(`brands.json: "${slug}" is missing name`);
      if (!VALID_TIERS.includes(b.tier)) fail(`brands.json: "${slug}" tier must be one of ${VALID_TIERS.join('/')} (got ${JSON.stringify(b.tier)})`);
      // example is optional (Sprint 79): flags demo/example brands so real
      // metrics rules and the founding-spot count skip them.
      if (b.example != null && typeof b.example !== 'boolean') {
        fail(`brands.json: "${slug}" example must be a boolean when present (got ${JSON.stringify(b.example)})`);
      }
      if (!Array.isArray(b.products) || b.products.length === 0) {
        fail(`brands.json: "${slug}" needs a non-empty products array`);
      } else if (!b.products.some((p) => p && p.name && p.price)) {
        fail(`brands.json: "${slug}" needs at least one product with both name and price`);
      }
      // Plugin identity (Sprint 110). `id` is permanent and links a store's
      // page to this product; store_ids are the store's own codes for it. Any
      // one code must point at exactly one product, whatever its case.
      const codes = new Map();
      for (const p of Array.isArray(b.products) ? b.products : []) {
        if (!p) continue;
        const label = `brands.json: "${slug}" product "${p.name || '(unnamed)'}"`;
        if (typeof p.id !== 'string' || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(p.id)) {
          fail(`${label} needs an id of lowercase letters, digits and single hyphens (got ${JSON.stringify(p.id)})`);
        }
        if (p.store_ids != null && (!Array.isArray(p.store_ids) || p.store_ids.some((c) => typeof c !== 'string' || !c.trim()))) {
          fail(`${label} store_ids must be an array of non-empty strings`);
          continue;
        }
        for (const c of [p.id, ...(p.store_ids || [])]) {
          const key = String(c).trim().toLowerCase();
          if (codes.has(key)) fail(`${label} code "${c}" is already used by "${codes.get(key)}"`);
          codes.set(key, p.name);
        }
      }
      // Websites allowed to run the plugin for this brand: exact https origins.
      if (b.embed_origins != null) {
        if (!Array.isArray(b.embed_origins)) fail(`brands.json: "${slug}" embed_origins must be an array`);
        else for (const o of b.embed_origins) {
          let ok = false;
          try { const u = new URL(o); ok = u.protocol === 'https:' && u.origin === o; } catch { /* not a URL */ }
          if (!ok) fail(`brands.json: "${slug}" embed_origins entry ${JSON.stringify(o)} must look exactly like "https://www.example.com" (https, lowercase, no path or trailing slash)`);
        }
      }
      // Fit-engine fields (Sprint 50) — all optional, but must be well-formed
      // when present: the engine trusts these numbers without re-validating.
      for (const p of Array.isArray(b.products) ? b.products : []) {
        if (!p) continue;
        const label = `brands.json: "${slug}" product "${p.name || '(unnamed)'}"`;
        if (p.dims != null) {
          if (typeof p.dims !== 'object' || Array.isArray(p.dims)) {
            fail(`${label} dims must be an object of cm measurements`);
          } else {
            for (const [k, v] of Object.entries(p.dims)) {
              if (!VALID_DIM_KEYS.includes(k)) fail(`${label} dims key "${k}" must be one of ${VALID_DIM_KEYS.join('/')}`);
              if (!Number.isFinite(v) || v < 10 || v > 200) fail(`${label} dims.${k} must be a finite number between 10 and 200 (got ${JSON.stringify(v)})`);
            }
          }
        }
        if (p.fit != null && !VALID_FITS.includes(p.fit)) {
          fail(`${label} fit must be one of ${VALID_FITS.join('/')} (got ${JSON.stringify(p.fit)})`);
        }
        if (p.sample_size != null && !VALID_SAMPLE_SIZES.includes(p.sample_size)) {
          fail(`${label} sample_size must be one of ${VALID_SAMPLE_SIZES.join('/')} (got ${JSON.stringify(p.sample_size)})`);
        }
        // sizes is optional (Sprint 84): the stocked-size array carried from
        // the submission — the size row and recommendSize are limited to it.
        if (p.sizes != null) {
          if (!Array.isArray(p.sizes) || p.sizes.length === 0) {
            fail(`${label} sizes must be a non-empty array of stocked sizes`);
          } else {
            for (const s of p.sizes) {
              if (!VALID_SAMPLE_SIZES.includes(s)) fail(`${label} sizes entry ${JSON.stringify(s)} must be one of ${VALID_SAMPLE_SIZES.join('/')}`);
            }
            if (new Set(p.sizes).size !== p.sizes.length) fail(`${label} sizes contains duplicates`);
          }
        }
      }
    }
  } catch { /* parse failure already reported by the earlier brands.json check */ }
}
{
  const VALID_STATUSES = ['submitted', 'reviewing', 'live'];
  if (!existsSync(join(root, 'submissions.json'))) {
    fail('submissions.json is missing (Worker-managed — see CLAUDE.md)');
  } else {
    try {
      const subs = JSON.parse(read('submissions.json'));
      if (!Array.isArray(subs)) {
        fail('submissions.json: must be an array');
      } else {
        subs.forEach((s, i) => {
          const label = `submissions.json entry ${i} (${(s && s.ref) || 'no ref'})`;
          for (const field of ['ref', 'brand_name', 'brand_email']) {
            if (!s || !s[field]) fail(`${label}: missing ${field}`);
          }
          if (!s || !VALID_STATUSES.includes(s.status)) {
            fail(`${label}: status must be one of ${VALID_STATUSES.join('/')} (got ${JSON.stringify(s && s.status)})`);
          }
          if (!s || !Array.isArray(s.products)) fail(`${label}: missing products array`);
        });
      }
    } catch (e) {
      fail(`submissions.json: ${e.message}`);
    }
  }
}

// ── FAQPage JSON-LD ↔ visible copy consistency ──
// Schema copy must never drift from on-page copy (same invariant class as
// the business-day promises): every FAQPage question must appear verbatim
// in the page's visible HTML. Script blocks are stripped before searching
// so the JSON-LD itself can't satisfy the check.
{
  for (const f of htmlFiles) {
    const html = read(f);
    const visible = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
    for (const m of html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/gi)) {
      if (!m[1].includes('FAQPage')) continue;
      let ld;
      try {
        ld = JSON.parse(m[1]);
      } catch (e) {
        fail(`${f}: FAQPage JSON-LD block is not valid JSON — ${e.message}`);
        continue;
      }
      if (ld['@type'] !== 'FAQPage') continue;
      const entities = Array.isArray(ld.mainEntity) ? ld.mainEntity : [];
      if (entities.length === 0) fail(`${f}: FAQPage JSON-LD has an empty mainEntity`);
      for (const q of entities) {
        if (!q || !q.name) {
          fail(`${f}: FAQPage mainEntity entry is missing its question name`);
        } else if (!visible.includes(q.name)) {
          fail(`${f}: FAQPage question does not appear verbatim in visible page copy: "${q.name}"`);
        }
      }
    }
  }
}

// ── Sprint 71 warnings: live products without buy_urls; founding-count drift ──
// Both are warnings, not failures: they flag hand-maintained data that has
// drifted, which needs a human decision rather than a blocked push.
{
  try {
    const brands = JSON.parse(read('brands.json'));
    // Every product in brands.json is live on the storefront by definition —
    // one whose buy_url is missing gives shoppers a BUY button that only
    // shows a "store link not available" toast.
    for (const [slug, b] of Object.entries(brands)) {
      for (const p of Array.isArray(b.products) ? b.products : []) {
        if (p && p.name && (p.buy_url == null || p.buy_url === '')) {
          warn(`brands.json: "${slug}" product "${p.name}" has no buy_url — its BUY button only shows a toast; fill it before announcing the brand`);
        }
      }
    }
    // founding-count.json is hand-maintained; notice when it disagrees with
    // the actual founding-tier brand count. Example brands (example: true)
    // never occupy a founding spot, so they are excluded — a warning that
    // fires on every run is a dead warning (Sprint 79).
    const foundingSlugs = Object.entries(brands).filter(([, b]) => b.tier === 'founding' && b.example !== true).map(([s]) => s);
    const fc = JSON.parse(read('founding-count.json'));
    if (typeof fc.filled === 'number' && fc.filled !== foundingSlugs.length) {
      warn(`founding-count.json: filled is ${fc.filled} but brands.json has ${foundingSlugs.length} founding-tier brand(s)${foundingSlugs.length ? ` (${foundingSlugs.join(', ')})` : ''} — update one, or confirm the difference is deliberate (e.g. demo brands don't take a spot)`);
    }
  } catch { /* parse failures already reported by the earlier checks */ }
}

// ── Sprint 55: dashboard + fitting-room invariants ──
// dashboard.html renders brand-typed data and must stay unindexed, escaped,
// and honest about analytics; brand-demo's fitting room must keep its
// storage anchors (key + cap) so the localStorage contract never drifts.
{
  const d = read('dashboard.html');
  if (!/<meta name="robots" content="noindex/.test(d)) fail('dashboard.html: noindex robots meta is missing');
  if (!d.includes('function esc(')) fail('dashboard.html: esc( definition is missing (brand-typed data must be escaped)');
  if (!d.includes('arrive with launch')) fail('dashboard.html: the "arrive with launch" analytics honesty line is missing');
  const bd = read('brand-demo.html');
  if (!bd.includes('FITROOM_KEY')) fail('brand-demo.html: fitting-room storage anchor FITROOM_KEY is missing');
  if (!bd.includes('FITROOM_CAP')) fail('brand-demo.html: fitting-room cap constant FITROOM_CAP is missing');
  // Sprint 60: remembered-measurements storage anchor and the look-download
  // definition must survive refactors the same way the fitting room's do.
  if (!bd.includes('MEASURE_KEY')) fail('brand-demo.html: remembered-measurements anchor MEASURE_KEY is missing');
  if (!bd.includes('function downloadLook(')) fail('brand-demo.html: downloadLook definition is missing');
  // Sprint 62: the measured-dimensions trust badge must not silently vanish.
  if (!bd.includes('MEASURED ✓')) fail('brand-demo.html: measured-dimensions badge string "MEASURED ✓" is missing');
}

// ── Sprint 80: no credentials under /workers/ ──
// Worker source is versioned here with a hard rule: secret NAMES only.
// Conservative heuristic (false failures are worse than none): a key-ish
// variable name assigned a 32+ character literal fails the run.
{
  const wdir = join(root, 'workers');
  if (existsSync(wdir)) {
    const scanDir = (dir) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, entry.name);
        if (entry.isDirectory()) { scanDir(p); continue; }
        const text = readFileSync(p, 'utf8');
        const hit = text.match(/(?:key|token|secret|password|credential)[\w-]*["']?\s*[:=]\s*["'][A-Za-z0-9_\-]{32,}["']/i);
        if (hit) {
          fail(`workers/: possible committed credential in ${p.slice(root.length + 1).replace(/\\/g, '/')} — "${hit[0].slice(0, 48)}…" (secret NAMES only in this tree)`);
        }
      }
    };
    scanDir(wdir);
  }
}

// ── Sprint 89: worker source must be real and complete ──
// Every folder under workers/ carries BOTH worker.js and README.md, and
// worker.js must be non-empty and parse as a JS module — a zero-byte or
// truncated dashboard export must fail the push (this exact failure has
// happened once). Also reject leftover multipart boundaries from a
// dashboard export (a line starting with -- followed by a long hex run).
{
  const wdir = join(root, 'workers');
  if (existsSync(wdir)) {
    const tmp = mkdtempSync(join(tmpdir(), 'mirr-verify-worker-'));
    try {
      for (const entry of readdirSync(wdir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const folder = `workers/${entry.name}`;
        const workerPath = join(wdir, entry.name, 'worker.js');
        const readmePath = join(wdir, entry.name, 'README.md');
        if (!existsSync(readmePath)) fail(`${folder}: README.md is missing`);
        if (!existsSync(workerPath)) { fail(`${folder}: worker.js is missing`); continue; }
        const src = readFileSync(workerPath, 'utf8');
        if (!src.trim()) { fail(`${folder}: worker.js is empty — a truncated or zero-byte export`); continue; }
        const boundary = src.split('\n').find((l) => /^--[0-9a-f]{20,}/.test(l.trim()));
        if (boundary) {
          fail(`${folder}: worker.js contains a multipart boundary line ("${boundary.trim().slice(0, 40)}…") — a dashboard export artefact, re-export cleanly`);
        }
        // Workers are ES modules — check via a .mjs temp file so node
        // parses `export default` correctly.
        const tmpFile = join(tmp, `${entry.name}.mjs`);
        writeFileSync(tmpFile, src);
        const res = spawnSync(process.execPath, ['--check', tmpFile], { encoding: 'utf8' });
        if (res.status !== 0) {
          const errLine = (res.stderr || '').split('\n').find((l) => l.trim()) || 'syntax error';
          fail(`${folder}: worker.js does not parse as JavaScript — ${errLine.replace(tmp, '').trim()}`);
        }
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }
}

// ── Sprint 78: fit engine is a single-source-of-truth module ──
// The engine must exist, export every function, and never be silently
// re-inlined into brand-demo (which must load it via script tag instead).
{
  if (!existsSync(join(root, 'fit-engine.js'))) {
    fail('fit-engine.js is missing — the fit math has no source of truth');
  } else {
    const fe = read('fit-engine.js');
    for (const fn of ['scoreCirc', 'scoreLength', 'gradeDims', 'computeFit', 'recommendSize']) {
      if (!fe.includes('function ' + fn + '(')) fail(`fit-engine.js: function ${fn} is missing`);
    }
    if (!fe.includes('module.exports')) fail('fit-engine.js: dual-context module.exports is missing (the test suite cannot load it)');
    const bd = read('brand-demo.html');
    if (!bd.includes('src="/fit-engine.js"')) fail('brand-demo.html: does not load /fit-engine.js');
    if (/function computeFit\(/.test(bd)) fail('brand-demo.html: computeFit is re-inlined — fit-engine.js must stay the only definition');
  }
}

// ── Sprint 58: metrics beacon invariants ──
// The beacons are dormant-safe wrappers; the guard makes sure the wrapper
// pattern never quietly turns into a body replacement — buyClick's ORIGINAL
// declaration must still carry its UTM attribution logic.
{
  const bd = read('brand-demo.html');
  if (!bd.includes('METRICS_WORKER')) fail('brand-demo.html: METRICS_WORKER const is missing');
  const bc = bd.match(/function buyClick\(\) \{[\s\S]*?\n\}/);
  if (!bc) {
    fail('brand-demo.html: buyClick function declaration not found');
  } else if (!bc[0].includes('utm_source=mirr')) {
    fail('brand-demo.html: buyClick original body lost its UTM attribution (utm_source=mirr) — the metrics wrapper must augment, not replace');
  }
}

// ── Inline <script> blocks must parse: node --check on each extracted block ──
// Catches JS syntax errors (e.g. an unescaped apostrophe breaking a string)
// that would silently kill a page's entire script at runtime. Skips JSON-LD
// blocks and external src= scripts.
{
  const tmp = mkdtempSync(join(tmpdir(), 'mirr-verify-'));
  try {
    for (const f of htmlFiles) {
      const html = read(f);
      let i = 0;
      for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
        const attrs = m[1];
        if (/\bsrc\s*=/.test(attrs) || /application\/ld\+json/.test(attrs)) continue;
        if (!m[2].trim()) continue;
        i += 1;
        const tmpFile = join(tmp, `${f}.${i}.js`);
        writeFileSync(tmpFile, m[2]);
        const res = spawnSync(process.execPath, ['--check', tmpFile], { encoding: 'utf8' });
        if (res.status !== 0) {
          const errLine = (res.stderr || '').split('\n').find((l) => l.trim()) || 'syntax error';
          fail(`${f}: inline script block ${i} has a JS syntax error — ${errLine.replace(tmp, '').trim()}`);
        }
      }
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

if (warnings.length > 0) {
  console.warn(`⚠ ${warnings.length} warning(s) — drift to review, not failures:\n`);
  for (const m of warnings) console.warn(`  ${m}`);
  console.warn('');
}
if (failures.length > 0) {
  console.error(`✗ ${failures.length} verification failure(s):\n`);
  for (const m of failures) console.error(`  ${m}`);
  process.exit(1);
}
console.log(`✓ All structural checks pass across ${htmlFiles.length} HTML file(s).`);

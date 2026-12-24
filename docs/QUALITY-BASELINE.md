# QUALITY-BASELINE.md

Recorded performance / accessibility baseline so regressions become visible —
the structural checks (verify.mjs) cannot see scores. Re-run after any sprint
that changes page structure and update this file (rule recorded in CLAUDE.md).

## Method (reproducible)

- **Tool:** Lighthouse 13.4.1 via `npx --yes lighthouse`, headless Chrome
  (`--chrome-flags="--headless=new"`, stable desktop Chrome at
  `C:\Program Files\Google\Chrome\Application\chrome.exe`), default mobile
  emulation and throttling, categories
  `performance,accessibility,best-practices,seo`.
- **Target:** the live site (https://www.trymirr.com), not localhost —
  real hosting, real network. Run each page once; performance wobbles a few
  points between runs, the other three categories are stable.
- **Page weight:** Lighthouse's `total-byte-weight` audit (KiB, transferred).
- Known harmless noise on this machine: chrome-launcher exits 1 with an
  `EPERM … lighthouse.<n>` temp-dir cleanup error AFTER the report is
  written. Ignore the exit code; check the JSON exists.

**Sprint 97 spot-check (2026-08-22, post-residue-sweep deploy):** index
88 / a11y 100, brand-demo 76 / a11y 96 — inside the Sprint 94 bands,
nothing regressed by the tap-area, label-floor, thumbnail-dimension, and
per-page OG-card changes. The residue list is now empty: what remains
open needs founder decisions (CONTENT FINDINGS above, RUNBOOK FOUND #2
mechanism, brand-demo's two pre-existing a11y findings) or customers,
not code.

## Baseline — 2026-08-22 (live site, post-Sprint-94 deploy; two runs on the changed pages)

| Page | Perf (runs) | A11y | Best practices | SEO | Weight |
|---|---|---|---|---|---|
| index.html | 75 / 90 | 100 | 100 | 100 | **307 KiB** (was 393) |
| brand-demo.html | **81 / 77** (was 70) | 96 | 100 | 100 | 354 KiB |
| founding-brands.html | 98 | 100 | 100 | 100 | 132 KiB |

Sprint 94 (preconnects everywhere; audited font-weight pruning on the
two measured pages; brand-demo's #bhdr space reserve + brands.json
preload + image-host preconnects) measured out as: brand-demo perf
70 → 77/81 with CLS 0.2235 → 0/0.181 (the reserve caps the big shift;
a residual font-swap shift appears in some runs) and LCP 4.6s → 3.9/4.1s;
index page weight −86 KiB from dropped font files with the perf score
inside its usual wobble band (75/90 spans the prior 84/88). Accessibility
unchanged everywhere. Nothing reverted: both pages' changes are backed
by a measured improvement (score or bytes).

## Baseline — 2026-08-21 (live site, post-Sprint-93/93.1 deploy)

| Page | Perf | A11y | Best practices | SEO | Weight |
|---|---|---|---|---|---|
| index.html | 88 | 100 | 100 | 100 | 393 KiB |
| brand-demo.html | 70 | 96 | 100 | 100 | 353 KiB |
| founding-brands.html | 98 | 100 | 100 | 100 | 132 KiB |

Sprints 93/93.1 (mobile 16px input floor, 11px text floor, 44px hit
areas at all widths) left accessibility exactly where Sprint 81 put it —
100/96/100, with brand-demo's 96 still capped only by its two recorded
pre-existing findings below. Perf differences vs 2026-08-19 (84→88,
74→70) are run-to-run wobble, not measured effects.

## Baseline — 2026-08-19 (live site, post-Sprint-81 deploy)

| Page | Perf | A11y | Best practices | SEO | Weight |
|---|---|---|---|---|---|
| index.html | 84 | 100 | 100 | 100 | 394 KiB |
| brand-demo.html | 74 | 96 | 100 | 100 | 352 KiB |
| founding-brands.html | 98 | 100 | 100 | 100 | 133 KiB |

Sprint 81 closed both OPEN accessibility findings from the 2026-08-18
baseline: every page now has a single `<main>` landmark plus a skip link,
and the failing brand-colour combinations were darkened to `--sky-text`
(ratios recorded in the Sprint 81 commit body). Performance moved for the
usual wobble reasons plus lighter render work — not a measured
optimisation; treat 84/74/98 as the new reference, not a claim.

**Remaining OPEN (brand-demo a11y 96 — pre-existing, surfaced once
contrast/landmark noise cleared):**

1. `label-content-name-mismatch` — the four product cards' accessible
   names don't start with their visible text (badge/label spans inside
   the card). Needs a card-markup decision.
2. `link-in-text-block` — the "Powered by Mirr" footer link is
   distinguished from surrounding text by colour alone.

## Before — 2026-08-18 (live site, pre-Sprint-80-fix deploy)

| Page | Perf | A11y | Best practices | SEO | Weight |
|---|---|---|---|---|---|
| index.html | 72 | 88 | 100 | 100 | 394 KiB |
| brand-demo.html | 73 | 90 | 100 | 100 | 352 KiB |
| founding-brands.html | 93 | 94 | 100 | 100 | 133 KiB |

## index.html accessibility findings (score was 88)

**FIXED in Sprint 80** — `label`: the hero fitting-card mockup's five
readonly example inputs had no associated labels; each now carries an
`aria-label` ("Height — example value" …). Verified locally post-fix:
accessibility 94, label audit passing (a11y-only run against the same
build; expect ~94 live after deploy).

**Recorded OPEN at the time — both fixed in Sprint 81 (see current baseline above):**

1. `color-contrast` — brand-styled elements fail AA contrast: the dark
   announcement band (`.band` and its `em`), the dark hero button
   (`.btn-dark`), and the sky hero stat numbers (`.hero-stat-num`). These
   are brand-colour choices (sky-on-dark / sky-on-page); changing them is a
   design call, not a mechanical fix. Note: Sprint 8's AA pass covered the
   tokens; these hero/band combinations postdate or escaped it.
2. `landmark-one-main` — index.html has no `<main>` landmark. Adding one
   wraps most of the page and touches structure/selectors; do it
   deliberately, then re-run this baseline. brand-demo and founding-brands
   share the same gap (their a11y scores absorb it at 90/94).

## CONTENT FINDINGS — Sprint 86 integrity sweep (2026-08-19)

Full-site cold read, all 18 pages. Small unambiguous fixes were applied in
the Sprint 86 commit. Sprint 88 (same day) settled the launch-state
narrative — decision applied: **Mirr is pre-launch; the demo is live and
real; the marketplace is not open; no checkout exists.** Status of each
finding:

1. ~~Launch-state language varies by page.~~ **RESOLVED in Sprint 88:**
   about now says "Mirr starts with…" (capability, no launch claim),
   founding-brands says "Mirr is pre-launch and onboarding its first
   brands" (static + JS render), index's "launches soon" was already
   correct. Dashboard's live-counter label became "since tracking began" —
   nothing has launched, the counter starts at the worker's deploy date.
2. ~~index describes at-launch mechanics as present fact.~~ **RESOLVED in
   Sprint 88:** every payout/order/fulfilment claim now carries "From
   launch" (both step-04 blocks, the founding-perks list, and the three
   FAQ answers — visible copy and FAQPage JSON-LD kept verbatim-identical).
3. **terms.html legal substance** — MITIGATED in Sprint 88: §3 and §5 now
   open with a clearly-marked pre-launch note ("describes how Mirr will
   operate once checkout goes live; does not apply today; BUY takes you to
   the brand's own store"). The underlying legal text is unchanged —
   rewriting it remains a lawyer/founder task.
4. ~~"Create your free brand account."~~ **RESOLVED in Sprint 88:** now
   "Tell us about your brand — free", and the two "ACCOUNT VERIFIED" stat
   labels (index hero, list-your-brand) read "BRAND VERIFIED".
5. ~~Unverifiable absolute.~~ **RESOLVED in Sprint 88:** "We haven't found
   another marketplace that offers this combination."
6. **privacy/terms forward-looking sections** — MITIGATED in Sprint 88:
   privacy §1 and §5 carry the same pre-launch notes (accounts/orders
   apply from launch; today measurements and saved looks stay on the
   shopper's device). Full recast of the legal documents stays on the
   founders' list. (The go-live confirmation email question was answered
   in Sprint 89 — the worker source confirms it is manual by design;
   RUNBOOK FOUND #2.)

7. **(Sprint 96 dress rehearsal)** how-to-measure's #garments section
   makes no per-style time claim, while for-brands and the outreach
   templates say "a few minutes per style". No contradiction — the guide's
   five flat measurements are consistent with minutes — but the guide
   never *reinforces* the claim. Consider one honest line ("a tape
   measure and a few minutes per style") in the guide; copy call.

8. ~~Unsupported returns-reduction claim.~~ **RESOLVED in Sprint 102
   (2026-11-17).** index's "What about returns?" FAQ asserted "The goal
   of Mirr is to significantly reduce returns — customers who try on
   before buying are far more confident." [The next sentence is WRONG,
   corrected in Sprint 106 below.] There is no field evidence for
   that, for any virtual try-on product: a systematic review of 69 VTO
   studies (https://www.mdpi.com/2076-3417/14/24/11839) found no field
   research measuring actual return rates — the literature measures
   purchase *intention* — and notes retailers are themselves sceptical
   that VTO significantly reduces returns. The common "up to 40%" figures
   come from VTO vendors. The position changed from asserting a result to
   committing to measure one. Changes:
   - index.html FAQ, visible `.faq-a` AND FAQPage JSON-LD (kept
     byte-identical): that sentence is now "Mirr is built to reduce
     wrong-size returns, and we report each brand's try-on and fit data
     so you can see whether it does. We don't quote an industry
     percentage: the published research on virtual try-on measures
     shopper intent, not actual return rates." The refund and
     commission-reversal sentences are unchanged.
   - for-brands.html THE PROBLEM: "reduce return rates" → "reduce
     wrong-size returns" (the "not eliminate them" clause kept), plus one
     new paragraph declining to put a percentage on it and committing to
     report the brand's own try-on and fit data. It names the industry
     "fewer returns" promise only in order to reject it.
   - list-your-brand.html: meta description and og:description (kept
     identical) "fewer returns" → "fit scored against your real
     measurements"; benefit bullet "Fewer returns — customers know it
     fits before ordering" → "Fit checked against your real measurements
     — not a generic size chart".
   - The one-page pitch PDF had already been rewritten the same way.
   - docs/OUTREACH.md (follow-up commit, same sprint): the outreach kit's
     header listed **"reduces returns"** as locked language for brand
     emails, which would have steered the next email back to the old
     assertion. It now reads "built to reduce wrong-size returns (never
     eliminates, never an industry percentage …)". The templates never
     made the claim and are unchanged.

   **Correction (Sprint 106, 2026-12-24).** The statement above that no
   field research measures returns was wrong, and Sprint 102's public
   copy repeated it ("the published research on virtual try-on measures
   shopper intent, not actual return rates"). Field evidence exists:
   Gallino, S. & Moreno, A. (2018), "The Value of Fit Information in
   Online Retail: Evidence from a Randomized Field Experiment",
   *Manufacturing & Service Operations Management* 20(4), 767–787,
   doi:10.1287/msom.2017.0686. It ran randomized field experiments with an
   online apparel retailer's virtual fitting tool (fit information and
   size recommendations) and measured real customer behaviour. Its
   abstract reports higher conversion and order value and lower
   fulfillment costs from returns and home try-on. (Checked against the
   Crossref record and abstract; the publisher's full text was not
   reachable, and the abstract states no return rate as such.) No
   percentage from it is quoted anywhere, deliberately: it measures
   another retailer's tool, not Mirr.
   Sprint 106 therefore removed every claim about what "the published
   research" shows, and every promise to report "fit data", which Mirr
   does not report to brands. What it can show a brand today is try-on
   and buy-click counts. Now:
   - index.html returns FAQ, visible `.faq-a` AND FAQPage JSON-LD (kept
     byte-identical): the answer ends "Mirr is built to reduce wrong-size
     returns. We don't promise a percentage, because we don't have our
     own results yet."
   - for-brands.html: the second THE PROBLEM paragraph now reads "We
     won't put a percentage on that either, because we don't have our own
     results yet. What we will do is show you how many shoppers try on
     your garments and click through to buy."
   - docs/OUTREACH.md locked language: "try-on and buy-click counts", no
     "fit data".
   The reason for quoting no percentage is now *we have no results of our
   own*, not *nobody has measured it*. Keep it that way.

   **Deliberately left alone:** about.html "brands deserve fewer returns"
   and the value titled "Fewer returns is good for everyone" — statements
   of intent on a page about motivation, not claims of proven effect; and
   about.html's NRF 2025 20–40% return-rate statistic — sourced, cited,
   and describes the *problem*, not Mirr's effect on it.

   **Do not reinstate the old claim** — or any percentage or "significantly
   reduces returns" wording — without Mirr's own measured per-brand
   return data. Someone else's published result, Gallino & Moreno
   included, is not Mirr's result. The ambition is unchanged; the claim
   waits for the numbers.

## Performance notes (recorded, not in scope to fix)

- index (72) and brand-demo (73) are held down mostly by render-blocking
  Google Fonts CSS and the hero/product Unsplash images (external, not
  size-attributed beyond Sprint 49's work). founding-brands (93) is the
  lightest page and shows what the others can reach.

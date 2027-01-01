---
name: production-readiness
description: Audit production builds, Google PageSpeed Insights (Mobile and Desktop) Core Web Vitals, and UX transitions (Playwright) before release. Use when preparing for production, checking site performance/accessibility/SEO, or verifying visual transition comfort (e.g. sign-in to account).
metadata:
  short-description: Production build audit with Lighthouse PSI parity (Mobile & Desktop) and Playwright UX checks
---

# Production readiness audit

Use this skill to verify production build quality, Google PageSpeed Insights (PSI) parity for Mobile and Desktop, accessibility, SEO, and UX transition comfort before releasing.

## When to use

- Before a production release or major deployment.
- After landing page, auth flow, layout, or global CSS/bundle refactors.
- When investigating slow mobile page loads, layout shifts (CLS), or jarring route transitions.

## Step 1: Build & bundle sanity check

1. Build both applications in production mode:

   ```sh
   pnpm build
   ```

   This compiles `@app/api` (rspack) and `@app/web` (Next.js production build).

2. Inspect the largest JS chunks in `apps/web/.next/static/chunks`:

   ```sh
   ls -lhS apps/web/.next/static/chunks/*.js | head -n 20
   ```

   Verify that no heavy admin, rich-text editor, or specialized SDK code leaks into public routes (`/`, `/faq`, `/sign-in`, `/sign-up`).

## Step 2: Lighthouse audit with Google PageSpeed Insights (PSI) parity

Run Lighthouse against a production `next start` served behind a gzip-enabled proxy so measurements reflect production Cloudflare/Nginx compression rather than raw uncompressed responses.

Run both PSI default profiles in one command with the bundled helper script [audit-psi.sh](./scripts/audit-psi.sh):

```sh
./.agents/skills/production-readiness/scripts/audit-psi.sh "$TARGET_URL" ./tmp/psi
```

The script runs both Mobile (Slow 4G PSI parity) and Desktop profiles via `pnpm dlx lighthouse`, prints a Markdown summary table of all 4 category scores and 5 lab metrics, and exits non-zero if any blocking Mobile target fails (Accessibility is reported as advisory).

To run the profiles individually:

1. **Mobile (PSI default / Slow 4G)** — 1.6 Mbps down / 750 Kbps up / 150 ms RTT / 4× CPU slowdown:

   ```sh
   NO_PROXY='*' CHROME_PATH=/usr/bin/google-chrome-stable pnpm dlx lighthouse "$TARGET_URL" \
     --chrome-flags="--headless=new --no-sandbox --disable-gpu --proxy-bypass-list=*" \
     --form-factor=mobile \
     --throttling-method=simulate \
     --throttling.rttMs=150 \
     --throttling.throughputKbps=1638.4 \
     --throttling.cpuSlowdownMultiplier=4 \
     --only-categories=performance,accessibility,best-practices,seo \
     --output=json \
     --output-path=./lighthouse-mobile.json
   ```

2. **Desktop (PSI default)** — 10 Mbps / 40 ms RTT / 1× CPU, 1350×940 viewport:

   ```sh
   NO_PROXY='*' CHROME_PATH=/usr/bin/google-chrome-stable pnpm dlx lighthouse "$TARGET_URL" \
     --chrome-flags="--headless=new --no-sandbox --disable-gpu --proxy-bypass-list=*" \
     --preset=desktop \
     --only-categories=performance,accessibility,best-practices,seo \
     --output=json \
     --output-path=./lighthouse-desktop.json
   ```

### Priority routes

- `/` — Home / landing page
- `/faq` — FAQ and receipt guide
- `/sign-in` and `/sign-up` — Auth pages (`noindex` is expected on auth pages, so ignore `is-crawlable` warnings there)

### Metrics to report

For every audited route and profile (Mobile & Desktop), report:

- **All 4 PSI category scores (0–100)**: **Performance**, **Accessibility**, **Best Practices**, **SEO**.
- **All 5 PSI lab metrics**: **FCP**, **LCP**, **TBT**, **CLS**, **Speed Index**.

### Target thresholds (Mobile)

| Category / Metric | Target |
| --- | --- |
| Performance | >= 80 |
| LCP | < 2.5s |
| TBT | < 200ms |
| CLS | < 0.1 |
| Accessibility | >= 80 (advisory / non-blocking; locked viewport zoom is intentional) |
| Best Practices | >= 95 |
| SEO (public pages) | >= 95 |

## Step 3: Playwright E2E & visual transition comfort (`/sign-in` -> `/account`)

1. Run the browser E2E suite against the production-like stack in Chromium:

   ```sh
   pnpm test:e2e:web
   ```

2. Specifically inspect **visual comfort on Slow 4G** for `/sign-in` -> `/account` (and `/sign-up` -> `/account`):
   - No dead or frozen button state between the API response and `/account` render.
   - No flash of unauthenticated content or jarring layout shift (CLS) during redirect.
   - Smooth loading indicator or skeleton remains visible until `/account` is painted.
   - Zero console errors and zero unexpected failed network requests (4xx/5xx).

## Step 4: Triage checklist

- **Hard constraint — viewport zoom**: **NEVER** modify `initialScale`, `maximumScale`, or `userScalable` in `apps/web/src/app/layout.tsx`. They are intentionally locked to prevent mobile Safari/WebView auto-zoom on inputs.
- **High LCP / TBT / Speed Index**:
  - Check uncompressed HTML size (`inlineCss`, RSC payload duplication).
  - Look for large unused JS chunks and defer non-critical widgets with `next/dynamic`.
  - Confirm gzip/brotli compression is enabled on the test proxy.
- **High CLS**:
  - Check unreserved skeleton, image, or accordion heights (for example FAQ sections or dynamically loaded cards).
  - Ensure images and media containers declare explicit aspect ratios or dimensions.
- **Accessibility (pragmatic / non-blocking)**:
  - Do **not** chase 95+ Lighthouse Accessibility scores or compromise visual design, brand colors, or decorative mockups solely to satisfy strict audit rules.
  - Focus only on practical ergonomics that directly improve everyday mobile/desktop UX, SEO, and autofill:
    - Comfortable touch targets (`>= 24–32 px`) on interactive buttons and icon toggles.
    - Readable primary copy and CTAs (ignore minor contrast warnings on decorative illustrations/mockups).
    - Proper `<label>` associations for form inputs (autofill / password managers) and basic `<main>` landmark.
- **SEO**:
  - Confirm public pages (`/`, `/faq`) include a concise, unique `meta description`.

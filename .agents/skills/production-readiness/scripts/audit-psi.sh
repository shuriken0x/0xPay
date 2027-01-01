#!/bin/sh
set -eu

if [ "$#" -lt 1 ] || [ "$#" -gt 2 ]; then
  echo "Usage: $0 <target-url> [output-dir]" >&2
  exit 1
fi

TARGET_URL="$1"
OUTPUT_DIR="${2:-./tmp/psi}"
mkdir -p "$OUTPUT_DIR"

MOBILE_JSON="$OUTPUT_DIR/lighthouse-mobile.json"
DESKTOP_JSON="$OUTPUT_DIR/lighthouse-desktop.json"

if [ -z "${CHROME_PATH:-}" ] && [ -x /usr/bin/google-chrome-stable ]; then
  CHROME_PATH="/usr/bin/google-chrome-stable"
fi

run_lighthouse() {
  if [ -n "${CHROME_PATH:-}" ]; then
    NO_PROXY='*' CHROME_PATH="$CHROME_PATH" pnpm dlx lighthouse "$@"
  else
    NO_PROXY='*' pnpm dlx lighthouse "$@"
  fi
}

echo "Running Lighthouse Mobile (Slow 4G PSI parity) for $TARGET_URL ..."
run_lighthouse "$TARGET_URL" \
  --chrome-flags="--headless=new --no-sandbox --disable-gpu --proxy-bypass-list=*" \
  --form-factor=mobile \
  --throttling-method=simulate \
  --throttling.rttMs=150 \
  --throttling.throughputKbps=1638.4 \
  --throttling.cpuSlowdownMultiplier=4 \
  --only-categories=performance,accessibility,best-practices,seo \
  --output=json \
  --output-path="$MOBILE_JSON" \
  --quiet

echo "Running Lighthouse Desktop (PSI parity) for $TARGET_URL ..."
run_lighthouse "$TARGET_URL" \
  --chrome-flags="--headless=new --no-sandbox --disable-gpu --proxy-bypass-list=*" \
  --preset=desktop \
  --only-categories=performance,accessibility,best-practices,seo \
  --output=json \
  --output-path="$DESKTOP_JSON" \
  --quiet

# shellcheck disable=SC2016
node -e '
const fs = require("node:fs");
const [mobilePath, desktopPath] = process.argv.slice(1);
const mobile = JSON.parse(fs.readFileSync(mobilePath, "utf8"));
const desktop = JSON.parse(fs.readFileSync(desktopPath, "utf8"));

const score = (r, id) => {
  const s = r.categories[id] && r.categories[id].score;
  return typeof s === "number" ? Math.round(s * 100) : "n/a";
};
const metricVal = (r, id) => {
  const a = r.audits[id];
  return a && typeof a.numericValue === "number" ? a.numericValue : null;
};
const fmtDisplay = (r, id) => (r.audits[id] && r.audits[id].displayValue) || "n/a";

console.log("\n### Lighthouse PSI Summary\n");
console.log("| Metric / Category | Mobile | Desktop | Mobile Target |");
console.log("| --- | ---: | ---: | --- |");
console.log(`| Performance | ${score(mobile, "performance")} | ${score(desktop, "performance")} | >= 80 (blocking) |`);
console.log(`| Accessibility | ${score(mobile, "accessibility")} | ${score(desktop, "accessibility")} | >= 80 (advisory) |`);
console.log(`| Best Practices | ${score(mobile, "best-practices")} | ${score(desktop, "best-practices")} | >= 95 (blocking) |`);
console.log(`| SEO | ${score(mobile, "seo")} | ${score(desktop, "seo")} | >= 95 (public pages; auth pages are noindex) |`);
console.log(`| FCP | ${fmtDisplay(mobile, "first-contentful-paint")} | ${fmtDisplay(desktop, "first-contentful-paint")} | informational |`);
console.log(`| LCP | ${fmtDisplay(mobile, "largest-contentful-paint")} | ${fmtDisplay(desktop, "largest-contentful-paint")} | < 2500ms (blocking) |`);
console.log(`| TBT | ${fmtDisplay(mobile, "total-blocking-time")} | ${fmtDisplay(desktop, "total-blocking-time")} | < 200ms (blocking) |`);
console.log(`| CLS | ${fmtDisplay(mobile, "cumulative-layout-shift")} | ${fmtDisplay(desktop, "cumulative-layout-shift")} | < 0.1 (blocking) |`);
console.log(`| Speed Index | ${fmtDisplay(mobile, "speed-index")} | ${fmtDisplay(desktop, "speed-index")} | informational |`);

const checks = [
  { name: "Performance", ok: score(mobile, "performance") >= 80 },
  { name: "LCP", ok: (metricVal(mobile, "largest-contentful-paint") ?? Infinity) < 2500 },
  { name: "TBT", ok: (metricVal(mobile, "total-blocking-time") ?? Infinity) < 200 },
  { name: "CLS", ok: (metricVal(mobile, "cumulative-layout-shift") ?? Infinity) < 0.1 },
  { name: "Best Practices", ok: score(mobile, "best-practices") >= 95 },
];

const failed = checks.filter((c) => !c.ok);
console.log("");
if (failed.length > 0) {
  console.error(`Blocking Mobile targets failed: ${failed.map((f) => f.name).join(", ")}`);
  process.exit(1);
}
console.log("All blocking Mobile PSI targets passed.");
' "$MOBILE_JSON" "$DESKTOP_JSON"

import AxeBuilder from "@axe-core/playwright"
import { expect, type Locator, type Page } from "@playwright/test"

declare global {
  interface Window {
    __e2eClsScore?: number
  }
}

export type AccessibilityImpact = "minor" | "moderate" | "serious" | "critical"

export interface ExpectAccessibleOptions {
  /** CSS selector to scope the axe scan to. */
  include?: string
  /** CSS selectors to exclude from the axe scan. */
  exclude?: string[]
  /** Axe rule IDs to disable for this scan. */
  disableRules?: string[]
  /** Violation impact levels that fail the assertion (defaults to `["critical", "serious"]`). */
  impacts?: AccessibilityImpact[]
}

export type NetworkProfile = "slow-4g" | "fast-3g" | "offline"

const NETWORK_PROFILES: Record<
  NetworkProfile,
  { offline: boolean; latency: number; downloadThroughput: number; uploadThroughput: number }
> = {
  "slow-4g": {
    offline: false,
    latency: 150,
    downloadThroughput: 204_800, // 1.6 Mbps in bytes/sec
    uploadThroughput: 96_000, // 750 Kbps in bytes/sec
  },
  "fast-3g": {
    offline: false,
    latency: 150,
    downloadThroughput: 180_000,
    uploadThroughput: 84_375,
  },
  offline: {
    offline: true,
    latency: 0,
    downloadThroughput: 0,
    uploadThroughput: 0,
  },
}

/**
 * Asserts that the page does not overflow horizontally beyond the viewport width.
 * Useful on both desktop and mobile viewports to catch layout regressions early.
 */
export async function expectNoHorizontalOverflow(page: Page, tolerancePx = 1): Promise<void> {
  const { scrollWidth, innerWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }))

  expect(
    scrollWidth,
    `Horizontal overflow detected: scrollWidth (${scrollWidth}px) exceeds innerWidth (${innerWidth}px) + tolerance (${tolerancePx}px)`,
  ).toBeLessThanOrEqual(innerWidth + tolerancePx)
}

/**
 * Installs an init script that tracks Cumulative Layout Shift (CLS) via PerformanceObserver.
 * Call before `page.goto(...)` so buffered and subsequent shifts are captured.
 * Entries with `hadRecentInput === true` are excluded per the Web Vitals CLS definition.
 */
export async function installClsTracker(page: Page): Promise<void> {
  await page.addInitScript(() => {
    window.__e2eClsScore = 0
    if (typeof PerformanceObserver === "undefined") {
      return
    }
    try {
      const observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          const shift = entry as PerformanceEntry & { value?: number; hadRecentInput?: boolean }
          if (!shift.hadRecentInput && typeof shift.value === "number") {
            window.__e2eClsScore = (window.__e2eClsScore ?? 0) + shift.value
          }
        }
      })
      observer.observe({ type: "layout-shift", buffered: true })
    } catch {
      // Browser environment does not support layout-shift PerformanceObserver entry type.
    }
  })
}

/** Returns the accumulated CLS score recorded by `installClsTracker`. */
export async function getClsScore(page: Page): Promise<number> {
  return page.evaluate(() => window.__e2eClsScore ?? 0)
}

/**
 * Asserts that the accumulated CLS score is at or below `maxCls` and returns the measured score.
 */
export async function expectLowCls(page: Page, maxCls = 0.05): Promise<number> {
  const score = await getClsScore(page)
  expect(score, `CLS score (${score.toFixed(4)}) exceeds maximum allowed (${maxCls})`).toBeLessThanOrEqual(maxCls)
  return score
}

/**
 * Runs an axe-core accessibility scan on the current page and fails if violations matching
 * the configured impact levels (default: `critical` and `serious`) are found.
 */
export async function expectAccessible(page: Page, options: ExpectAccessibleOptions = {}): Promise<void> {
  const { include, exclude, disableRules, impacts = ["critical", "serious"] } = options
  const builder = new AxeBuilder({ page })

  if (include) {
    builder.include(include)
  }
  if (exclude) {
    for (const selector of exclude) {
      builder.exclude(selector)
    }
  }
  if (disableRules && disableRules.length > 0) {
    builder.disableRules(disableRules)
  }

  const results = await builder.analyze()
  const impactSet = new Set<string>(impacts)
  const matching = results.violations.filter((violation) => violation.impact && impactSet.has(violation.impact))

  if (matching.length > 0) {
    const summary = matching
      .map((violation) => `[${violation.impact}] ${violation.id}: ${violation.help} (${violation.nodes.length} nodes)`)
      .join("\n")
    expect(matching, `Accessibility violations found:\n${summary}`).toEqual([])
  }
}

/**
 * Applies a CDP network throttling profile to the page and returns an async restore function
 * that disables throttling and detaches the CDP session.
 */
export async function withNetworkProfile(page: Page, profile: NetworkProfile): Promise<() => Promise<void>> {
  const browserName = page.context().browser()?.browserType().name() ?? "unknown"
  if (browserName !== "chromium") {
    throw new Error(`withNetworkProfile requires Chromium CDP and is not supported in ${browserName}`)
  }

  const client = await page.context().newCDPSession(page)
  await client.send("Network.enable")
  await client.send("Network.emulateNetworkConditions", NETWORK_PROFILES[profile])

  return async () => {
    await client.send("Network.emulateNetworkConditions", {
      offline: false,
      latency: 0,
      downloadThroughput: -1,
      uploadThroughput: -1,
    })
    await client.detach()
  }
}

/**
 * Injects simulated iOS safe-area CSS custom properties (defaulting to iPhone 15 Dynamic Island
 * + Home Indicator insets: 59px top, 34px bottom) before page scripts run.
 */
export async function injectIosSafeAreaInsets(
  page: Page,
  insets: { top?: number; bottom?: number } = {},
): Promise<void> {
  const top = insets.top ?? 59
  const bottom = insets.bottom ?? 34

  await page.addInitScript(
    ({ insetTop, insetBottom }) => {
      const styleId = "e2e-ios-safe-area"
      const apply = () => {
        if (!document.head || document.getElementById(styleId)) return
        const style = document.createElement("style")
        style.id = styleId
        style.textContent = `:root { --tg-safe-area-inset-top: ${insetTop}px; --tg-safe-area-inset-bottom: ${insetBottom}px; }`
        document.head.appendChild(style)
      }
      if (document.head) {
        apply()
      } else {
        document.addEventListener("DOMContentLoaded", apply, { once: true })
      }
    },
    { insetTop: top, insetBottom: bottom },
  )
}

/**
 * Asserts that a locator is visible inside the viewport and its center point is not covered
 * by a separate `fixed` or `sticky` chrome element (header, bottom nav, cookie bar, etc.).
 */
export async function expectNotOccludedByFixedChrome(page: Page, locator: Locator): Promise<void> {
  await locator.scrollIntoViewIfNeeded()
  const box = await locator.boundingBox()
  expect(box, "Target element has no bounding box").not.toBeNull()
  expect(box!.width, "Target element has zero width").toBeGreaterThan(0)
  expect(box!.height, "Target element has zero height").toBeGreaterThan(0)

  const viewport = page.viewportSize()
  expect(viewport, "Page has no viewport size").not.toBeNull()
  const cx = box!.x + box!.width / 2
  const cy = box!.y + box!.height / 2
  expect(cx, `Target center X (${cx}) is outside viewport width (${viewport!.width})`).toBeGreaterThanOrEqual(0)
  expect(cx, `Target center X (${cx}) is outside viewport width (${viewport!.width})`).toBeLessThanOrEqual(
    viewport!.width,
  )
  expect(cy, `Target center Y (${cy}) is outside viewport height (${viewport!.height})`).toBeGreaterThanOrEqual(0)
  expect(cy, `Target center Y (${cy}) is outside viewport height (${viewport!.height})`).toBeLessThanOrEqual(
    viewport!.height,
  )

  const blocker = await locator.evaluate(
    (el, point) => {
      const stack = document.elementsFromPoint(point.x, point.y)
      for (const top of stack) {
        if (top === el || el.contains(top) || top.contains(el)) {
          return null
        }
        let cursor: Element | null = top
        while (cursor && cursor !== document.body && cursor !== document.documentElement) {
          const position = window.getComputedStyle(cursor).position
          if (position === "fixed" || position === "sticky") {
            return {
              tag: cursor.tagName.toLowerCase(),
              id: cursor.id || null,
              className: typeof cursor.className === "string" ? cursor.className.slice(0, 120) : "",
              position,
            }
          }
          cursor = cursor.parentElement
        }
      }
      return null
    },
    { x: cx, y: cy },
  )

  expect(
    blocker,
    `Target element is occluded at (${Math.round(cx)}, ${Math.round(cy)}) by ${blocker?.position} <${blocker?.tag}>${blocker?.id ? `#${blocker.id}` : ""} (${blocker?.className})`,
  ).toBeNull()
}

/**
 * Asserts that all visible text-entry inputs, textareas, and selects use a computed font size
 * of at least `minFontPx` (default 16px to prevent iOS Safari auto-zoom / improve readability).
 */
export async function expectReadableMobileInputs(page: Page, minFontPx = 16): Promise<void> {
  const offenders = await page.evaluate((minPx) => {
    const excludedTypes = new Set([
      "hidden",
      "checkbox",
      "radio",
      "file",
      "range",
      "color",
      "button",
      "submit",
      "reset",
    ])
    const results: Array<{ tag: string; id: string; name: string; placeholder: string; fontSize: number }> = []
    const elements = document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(
      "input, textarea, select",
    )

    for (const el of elements) {
      if (el instanceof HTMLInputElement && excludedTypes.has(el.type.toLowerCase())) {
        continue
      }
      const style = window.getComputedStyle(el)
      if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
        continue
      }
      const rect = el.getBoundingClientRect()
      if (rect.width === 0 || rect.height === 0) {
        continue
      }
      const fontSize = parseFloat(style.fontSize)
      if (!Number.isFinite(fontSize) || fontSize < minPx) {
        results.push({
          tag: el.tagName.toLowerCase(),
          id: el.id,
          name: el.getAttribute("name") ?? "",
          placeholder: el.getAttribute("placeholder") ?? "",
          fontSize,
        })
      }
    }

    return results
  }, minFontPx)

  if (offenders.length > 0) {
    const details = offenders
      .map(
        (o) =>
          `<${o.tag}${o.id ? ` id="${o.id}"` : ""}${o.name ? ` name="${o.name}"` : ""}${o.placeholder ? ` placeholder="${o.placeholder}"` : ""}> fontSize=${o.fontSize}px`,
      )
      .join("\n")
    expect(offenders, `Inputs below ${minFontPx}px font size found:\n${details}`).toEqual([])
  }
}

/**
 * Asserts that visible interactive buttons and navigation links meet a minimum touch target size.
 */
export async function expectMinimumTouchTargets(page: Page, minPx = 28): Promise<void> {
  const offenders = await page.evaluate((threshold) => {
    const results: Array<{ tag: string; text: string; width: number; height: number }> = []
    const elements = document.querySelectorAll<HTMLElement>('button, [role="button"], nav a')

    for (const el of elements) {
      if (el.getAttribute("aria-hidden") === "true") {
        continue
      }
      const style = window.getComputedStyle(el)
      if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
        continue
      }
      const rect = el.getBoundingClientRect()
      if (rect.width === 0 || rect.height === 0) {
        continue
      }
      if (rect.width < threshold || rect.height < threshold) {
        results.push({
          tag: el.tagName.toLowerCase(),
          text: (el.getAttribute("aria-label") || el.textContent || "").trim().slice(0, 40),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        })
      }
    }

    return results
  }, minPx)

  if (offenders.length > 0) {
    const details = offenders.map((o) => `<${o.tag}> "${o.text}" (${o.width}x${o.height}px)`).join("\n")
    expect(offenders, `Touch targets below ${minPx}px found:\n${details}`).toEqual([])
  }
}

export interface ConsoleAndPageErrorCollector {
  pageErrors: Error[]
  consoleErrors: string[]
  /** Asserts that no uncaught page errors or console errors were emitted. */
  assertClean: () => void
}

/**
 * Attaches `pageerror` and `console` (`error` level) listeners to the page and returns
 * live arrays along with an `assertClean()` helper.
 */
export function collectConsoleAndPageErrors(page: Page): ConsoleAndPageErrorCollector {
  const pageErrors: Error[] = []
  const consoleErrors: string[] = []

  page.on("pageerror", (err) => pageErrors.push(err))
  page.on("console", (msg) => {
    if (msg.type() === "error") {
      consoleErrors.push(msg.text())
    }
  })

  return {
    pageErrors,
    consoleErrors,
    assertClean: () => {
      expect(pageErrors, `Unexpected page errors: ${pageErrors.map((e) => e.message).join("; ")}`).toEqual([])
      expect(consoleErrors, `Unexpected console errors: ${consoleErrors.join("; ")}`).toEqual([])
    },
  }
}

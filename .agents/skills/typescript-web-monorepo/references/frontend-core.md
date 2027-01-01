# Frontend core

Conventions for the Next.js frontend in this stack that styling, state and component rules in `SKILL.md` do not cover: screen edges and safe areas, viewport units and settings, responsive checks. Check the installed Next.js and Tailwind versions in `package.json` before relying on version-specific behavior.

Related: [../SKILL.md](../SKILL.md) for Tailwind, shadcn and state, `apps/web/AGENTS.md` for the admin UI.

Contents: [Safe areas](#safe-areas) · [Viewport and units](#viewport-and-units) · [Layout](#layout) · [Lottie animations](#lottie-animations) · [Toasts](#toasts) · [Verification](#verification)

## Safe areas

The root `viewport` export sets `viewportFit: "cover"`, so the page extends under notches, the home indicator and the Telegram fullscreen header. `globals.css` defines `--edge-top` and `--edge-bottom` on `:root`: the distance content must keep from the top and bottom screen edge. They are `0px` on desktop and in a plain browser. They are built from lower-level variables (`--safe-*`, `--content-safe-*`) that components never use directly.

Rules:

1. Components use only `--edge-top` and `--edge-bottom`. Never use `env(safe-area-inset-*)`, `--tg-*`, `--safe-*` or `--content-safe-*` in components, and do not change the formulas in `:root` without checking on a real device: they sum the device and Telegram insets.
2. One owner per edge. The nearest layout that owns the screen edge applies the padding. That is the root layout, or a nested layout when it renders its own shell, such as the admin layout. Run `rg -- '--edge-' apps/web/src` to find the owner before adding padding. Elements inside that padded container must not add it again, because the inset would be applied twice. Put the padding in a layout, never in a page.
3. An element anchored to the screen edge instead of the flow adds the inset itself: `position: fixed`, portals (Sheet, Drawer, Dialog, Popover, toasts) and `absolute` elements whose containing block touches the edge. The containing block of an `absolute` element is the padding box of its nearest positioned ancestor, so that ancestor's padding does not move it. This covers the admin `Header` and `Sidebar` too.
4. Quick test: if an element's edge coincides with the screen edge, it needs `--edge-*`. If it sits inside a card or any padded container, it does not.
5. A bottom sheet or fullscreen overlay keeps its last control clear of the home indicator with `--edge-bottom` and limits its height with `100dvh` minus `--edge-top`.

```css
/* In-flow container that owns the edge: a layout */
.screen {
  padding-top: var(--edge-top);
  padding-bottom: var(--edge-bottom);
}

/* Out of flow, anchored to the screen edge */
.floating-button {
  position: fixed;
  top: calc(var(--edge-top) + 0.75rem);
}

.sheet {
  position: fixed;
  inset-inline: 0;
  bottom: 0;
  padding-bottom: calc(var(--edge-bottom) + 1rem);
  max-height: calc(100dvh - var(--edge-top));
}
```

Tailwind equivalents: `pt-(--edge-top)`, `pb-(--edge-bottom)`, `top-[calc(var(--edge-top)+0.75rem)]`, `pb-[calc(var(--edge-bottom)+1rem)]`, `max-h-[calc(100dvh-var(--edge-top))]`.

## Viewport and units

- Use `dvh`, not `vh`, for full-height layouts: `100vh` includes the area under mobile browser toolbars.
- Anchor to the bottom with `bottom: 0`, not by computing from the viewport height. Telegram's `--tg-viewport-height` changes during gestures. When a height is needed inside Telegram, use `--tg-viewport-stable-height`.
- The `viewport` export in the root layout is deliberate. `maximumScale: 1` with `userScalable: false` disables zoom, and iOS 10+ ignores it by default. `interactiveWidget` is intentionally unset: the default is `resizes-visual`, and iOS Safari does not support the setting. Do not copy these flags elsewhere, remove them, or add `interactiveWidget` without testing sheets that contain inputs on a real device.
- With zoom disabled, `input`, `textarea` and `select` use at least 16px on mobile (`text-base md:text-sm`). Smaller fields make iOS zoom in on focus.
- Set the page background on `html` and `body`. The areas behind the notch and during overscroll show it.

## Layout

- Design for 390 px width first and verify new screens at 390 px and 1440 px.
- Prefer flex, grid and padding over absolute positioning. When layout cannot express the placement, use `absolute` or `fixed` and apply the safe-area rules above.
- No horizontal page scroll at either width. Fix the element that overflows (`min-w-0` on flex and grid children, a wide table inside its own `overflow-x-auto` wrapper) instead of hiding overflow on `body`.

## Lottie animations

- Always use `<LottiePlayer>` (`apps/web/src/components/lottie-player.tsx`) instead of raw `<Lottie src="/..." />`.
- Always pass an explicit `aspectRatio` matching the animation JSON's `w / h` (for example `"591 / 420"`) and explicit container sizing (such as `className="max-w-sm"`) so space is reserved before load and never collapses or causes CLS.
- Store animation JSON files in `deployment/static/animations/` and serve them from `/static/animations/<name>.json`.
- `<LottiePlayer>` loads `lottie-react` via `next/dynamic(..., { ssr: false })`, fetches remote JSON via `ky.get(src, { cache: "force-cache" }).json()` with module-level in-memory deduplication and caching, renders a centered loader inside the reserved box until ready, fades in smoothly, and renders a clean `fallback` (or `null`) on error.
- Passing a pre-imported JSON `object` directly as `src` is also supported for small, critical animations.

## Toasts

- Always use `ToastService` (`@client/toast`) instead of importing `toast` from `react-toastify` directly. `<ToastContainer>` sets `limit={3}` globally.
- Default variant labels are localized (`en` & `ru`: `Ошибка`, `Готово`, `Внимание`, `Информация`, `Загрузка`), and `autoClose` is variant-aware (`error`: 5000 ms, `warning`: 4500 ms, `loading`: `false`, `success`/`info`: container default).
- Calling `notify` (`success`, `warning`, `error`, `info`, `loading`) with an already-active `toastId` updates that toast in-place instead of stacking a duplicate.
- Avoid the `react-toastify` exit-animation trap: dismissing a pending toast and immediately creating a new toast (`ToastService.promise(..., { pending: {...}, success: false })` followed by `ToastService.success(...)`, or `ToastService.dismiss(id)` + `ToastService.success(...)` in the same tick) causes the new toast to render **below** the exiting toast and jump upward ~750ms later once the exit animation finishes.
- Keep `type: "default"` and `closeOnClick: false` constant on `react-toastify` calls (handling variant styling via `data-toast-variant` and click-to-close inside `<Toast>`), because changing `type` or `closeOnClick` on `toast.update()` makes React overwrite `.Toastify__toast`'s `className` and abort `Toastify--animate` mid-flight on fast API responses.
- Preferred patterns:
  1. String shorthand: `ToastService.success("Copied")` / `ToastService.error("Failed")` (`ToastContentInput = string | ToastContent`) works across all helpers.
  2. For single async actions (including discriminated-union responses such as sign-in returning `"success" | "mfa-required"`): use `ToastService.promise` and return `ToastContentInput` when a toast should appear or `false`/`null` from `success`/`error` callbacks when it should dismiss cleanly — the pending toast updates **in-place** with zero jump. Pass `pendingDelay` (ms) to suppress the loading spinner flash for fast requests.
  3. For multi-step manual flows: use `const task = ToastService.task("Uploading...")` with `task.progress(...)`, `task.success(...)`, `task.warning(...)`, `task.info(...)`, `task.error(errOrContent)`, and `task.dismiss()` (includes a post-settle guard).
  4. For manual `catch` blocks without `ToastService.promise`: call `ToastService.fromError(err)`. It suppresses `AbortError`/`CanceledError` (returning `null`), preserves plain user-facing `Error.message` (while filtering low-level runtime errors like `TypeError`/`SyntaxError`), and auto-deduplicates `NetworkError`, `ServerError`, and `RATE_LIMITED` via stable `toastId`.
  5. For clipboard copy actions: use `ToastService.copy(text, { success, error, locale })`, which deduplicates repeated clicks via `toast:clipboard-copy`.
  6. Interactive actions: pass `action: { label, onClick }` in `ToastContent`; clicking invokes `onClick` and closes the toast cleanly.

## Verification

Use automated browser verification (e.g. Playwright) for user-visible changes. Resize to 390×844, then to 1440×900. The resize changes only the viewport, so simulate the insets by setting the Telegram variables in page evaluation:

```js
for (const [k, v] of Object.entries({
  "--tg-safe-area-inset-top": "47px",
  "--tg-safe-area-inset-bottom": "34px",
  "--tg-content-safe-area-inset-top": "56px",
})) document.documentElement.style.setProperty(k, v)
```

Then check:

- Fixed and absolute controls, sheets, drawers, dialogs and toasts clear the top and bottom bands.
- `document.documentElement.scrollWidth <= innerWidth` at both widths.
- The console has no errors.

This simulates the variables, not a real iOS or Telegram rendering. After changing the `:root` formulas or the `viewport` export, confirm on a real device in Telegram fullscreen.
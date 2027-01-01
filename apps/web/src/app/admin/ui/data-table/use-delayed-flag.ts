"use client"

import { useEffect, useState } from "react"

/** Returns `true` only after `active` stays true for at least `delayMs`, preventing skeleton flashes. */
export function useDelayedFlag(active: boolean, delayMs: number): boolean {
  const [shown, setShown] = useState(false)

  useEffect(() => {
    if (!active) {
      const resetTimer = window.setTimeout(() => setShown(false), 0)
      return () => window.clearTimeout(resetTimer)
    }
    const timer = window.setTimeout(() => setShown(true), delayMs)
    return () => window.clearTimeout(timer)
  }, [active, delayMs])

  return active && shown
}

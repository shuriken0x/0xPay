"use client"

import { encodeQrMatrix } from "@/lib/qr"
import { useMemo } from "react"

export interface QrCodeProps {
  value: string
  size?: number
  label: string
}

export function QrCode({ value, size = 176, label }: QrCodeProps) {
  const pathData = useMemo(() => {
    try {
      const matrix = encodeQrMatrix(value)
      const quiet = 4
      const viewSize = matrix.size + quiet * 2
      const parts: string[] = []
      for (let r = 0; r < matrix.size; r++) {
        for (let c = 0; c < matrix.size; c++) {
          if (matrix.modules[r][c]) {
            parts.push(`M${c + quiet},${r + quiet}h1v1h-1z`)
          }
        }
      }
      return { viewSize, d: parts.join("") }
    } catch {
      return null
    }
  }, [value])

  if (!pathData) {
    return null
  }

  return (
    <div className="border-border shadow-xs inline-flex rounded-2xl border bg-white p-2.5">
      <svg
        role="img"
        aria-label={label}
        width={size}
        height={size}
        viewBox={`0 0 ${pathData.viewSize} ${pathData.viewSize}`}
        shapeRendering="crispEdges"
      >
        <rect width={pathData.viewSize} height={pathData.viewSize} fill="#ffffff" />
        <path d={pathData.d} fill="#090d16" />
      </svg>
    </div>
  )
}

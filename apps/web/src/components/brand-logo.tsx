import type { SVGProps } from "react"

export interface BrandLogoProps {
  size?: number
  showWordmark?: boolean
  className?: string
}

/**
 * 0xPay monogram mark: high-contrast geometric "0x" inside a rounded square
 * with a crisp blue accent on the "x" (adapts cleanly across Light & Dark themes).
 */
export function BrandMark({ size = 28, className = "", ...props }: { size?: number } & SVGProps<SVGSVGElement>) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 40 40"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      className={className}
      {...props}
    >
      <rect width="40" height="40" rx="11" className="fill-[#0f172a] dark:fill-[#f8fafc]" />
      <rect
        x="8.5"
        y="12.5"
        width="10.5"
        height="15"
        rx="5.25"
        strokeWidth="3.2"
        className="stroke-white dark:stroke-[#0f172a]"
      />
      <path
        d="M23 15.5L31 24.5M31 15.5L23 24.5"
        strokeWidth="3.2"
        strokeLinecap="round"
        className="stroke-[#60a5fa] dark:stroke-[#1d4ed8]"
      />
    </svg>
  )
}

export function BrandLogo({ size = 28, showWordmark = true, className = "" }: BrandLogoProps) {
  return (
    <span className={`inline-flex items-center gap-2.5 ${className}`.trim()}>
      <BrandMark size={size} className="shadow-xs shrink-0" />
      {showWordmark ? (
        <span className="text-foreground text-sm font-bold tracking-tight">
          <span className="text-primary dark:text-blue-400">0x</span>Pay
        </span>
      ) : null}
    </span>
  )
}

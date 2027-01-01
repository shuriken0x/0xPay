"use client"

import { Blockchain, BlockchainFormat, Token, TokenService } from "@share"
import Image from "next/image"

export function TokenIcon({ token, size = 32 }: { token: Token; size?: number }) {
  return (
    <Image
      src={TokenService.getIcon(token)}
      alt={token}
      width={size}
      height={size}
      unoptimized
      className="shrink-0 rounded-full object-contain"
    />
  )
}

export function TokenAssetCell({
  token,
  blockchain,
  primary,
  secondary,
}: {
  token: Token
  blockchain: Blockchain
  primary: string
  secondary?: string
}) {
  return (
    <div className="flex items-center gap-3">
      <TokenIcon token={token} size={34} />
      <div className="flex min-w-0 flex-col">
        <span className="text-foreground whitespace-nowrap text-sm font-medium">{primary}</span>
        <span className="text-muted-foreground whitespace-nowrap text-xs">
          {secondary ?? BlockchainFormat[blockchain] ?? blockchain}
        </span>
      </div>
    </div>
  )
}

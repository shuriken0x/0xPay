import { Blockchain, Token } from "@share"

/**
 * Pure TypeScript ISO/IEC 18004 Byte-mode QR Code encoder (ECC Level L, Versions 1–10).
 * Supports payloads up to 271 UTF-8 bytes — covering all crypto addresses and payment URIs
 * (BIP-21, Solana Pay, TON transfer URIs with memos) with zero external dependencies.
 */

interface VersionSpec {
  version: number
  totalCodewords: number
  ecPerBlock: number
  numBlocks: number
  alignments: readonly number[]
}

const VERSION_SPECS: readonly VersionSpec[] = [
  { version: 1, totalCodewords: 26, ecPerBlock: 7, numBlocks: 1, alignments: [] },
  { version: 2, totalCodewords: 44, ecPerBlock: 10, numBlocks: 1, alignments: [6, 18] },
  { version: 3, totalCodewords: 70, ecPerBlock: 15, numBlocks: 1, alignments: [6, 22] },
  { version: 4, totalCodewords: 100, ecPerBlock: 20, numBlocks: 1, alignments: [6, 26] },
  { version: 5, totalCodewords: 134, ecPerBlock: 26, numBlocks: 1, alignments: [6, 30] },
  { version: 6, totalCodewords: 172, ecPerBlock: 18, numBlocks: 2, alignments: [6, 34] },
  { version: 7, totalCodewords: 196, ecPerBlock: 20, numBlocks: 2, alignments: [6, 22, 38] },
  { version: 8, totalCodewords: 242, ecPerBlock: 24, numBlocks: 2, alignments: [6, 24, 42] },
  { version: 9, totalCodewords: 292, ecPerBlock: 30, numBlocks: 2, alignments: [6, 26, 46] },
  { version: 10, totalCodewords: 346, ecPerBlock: 18, numBlocks: 4, alignments: [6, 28, 50] },
]

function gfMultiply(a: number, b: number): number {
  let result = 0
  let x = a
  let y = b
  for (let i = 0; i < 8; i++) {
    if ((y & 1) !== 0) result ^= x
    const carry = x & 0x80
    x = (x << 1) & 0xff
    if (carry !== 0) x ^= 0x1d
    y >>>= 1
  }
  return result
}

function reedSolomonGenerator(degree: number): Uint8Array {
  let poly = new Uint8Array([1])
  let root = 1
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1)
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j]
      next[j + 1] ^= gfMultiply(poly[j], root)
    }
    poly = next
    root = gfMultiply(root, 2)
  }
  return poly
}

function reedSolomonRemainder(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = reedSolomonGenerator(ecCount)
  const rem = new Uint8Array(ecCount)
  for (const byte of data) {
    const factor = byte ^ rem[0]
    rem.copyWithin(0, 1)
    rem[ecCount - 1] = 0
    for (let j = 0; j < ecCount; j++) {
      rem[j] ^= gfMultiply(gen[j + 1], factor)
    }
  }
  return rem
}

function selectVersion(byteLength: number): VersionSpec {
  for (const spec of VERSION_SPECS) {
    const dataCodewords = spec.totalCodewords - spec.ecPerBlock * spec.numBlocks
    const charCountBits = spec.version >= 10 ? 16 : 8
    const capacityBytes = Math.floor((dataCodewords * 8 - 4 - charCountBits) / 8)
    if (byteLength <= capacityBytes) {
      return spec
    }
  }
  throw new Error(`QR payload length (${byteLength} bytes) exceeds maximum supported Version 10 capacity`)
}

function encodeDataCodewords(bytes: Uint8Array, spec: VersionSpec): Uint8Array {
  const dataCodewords = spec.totalCodewords - spec.ecPerBlock * spec.numBlocks
  const bits: number[] = []
  const pushBits = (value: number, width: number) => {
    for (let i = width - 1; i >= 0; i--) {
      bits.push((value >>> i) & 1)
    }
  }

  // Byte mode indicator (0100) + character count
  pushBits(0b0100, 4)
  pushBits(bytes.length, spec.version >= 10 ? 16 : 8)
  for (const b of bytes) {
    pushBits(b, 8)
  }

  // Terminator (up to 4 zero bits) and byte alignment
  const maxBits = dataCodewords * 8
  const terminator = Math.min(4, maxBits - bits.length)
  for (let i = 0; i < terminator; i++) bits.push(0)
  while (bits.length % 8 !== 0) bits.push(0)

  const out = new Uint8Array(dataCodewords)
  let outIdx = 0
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0
    for (let b = 0; b < 8; b++) {
      byte = (byte << 1) | bits[i + b]
    }
    out[outIdx++] = byte
  }

  let padToggle = true
  while (outIdx < dataCodewords) {
    out[outIdx++] = padToggle ? 0xec : 0x11
    padToggle = !padToggle
  }
  return out
}

function interleaveCodewords(data: Uint8Array, spec: VersionSpec): Uint8Array {
  const numLongBlocks = spec.totalCodewords % spec.numBlocks
  const shortBlockTotal = Math.floor(spec.totalCodewords / spec.numBlocks)
  const shortDataLen = shortBlockTotal - spec.ecPerBlock

  const dataBlocks: Uint8Array[] = []
  const ecBlocks: Uint8Array[] = []
  let offset = 0
  for (let b = 0; b < spec.numBlocks; b++) {
    const isLong = b >= spec.numBlocks - numLongBlocks
    const len = shortDataLen + (isLong ? 1 : 0)
    const slice = data.subarray(offset, offset + len)
    offset += len
    dataBlocks.push(slice)
    ecBlocks.push(reedSolomonRemainder(slice, spec.ecPerBlock))
  }

  const result = new Uint8Array(spec.totalCodewords)
  let idx = 0
  const maxDataLen = shortDataLen + (numLongBlocks > 0 ? 1 : 0)
  for (let i = 0; i < maxDataLen; i++) {
    for (const block of dataBlocks) {
      if (i < block.length) result[idx++] = block[i]
    }
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (const block of ecBlocks) {
      result[idx++] = block[i]
    }
  }
  return result
}

function computeFormatBits(mask: number): number {
  // ECC Level L = 01
  const data = (0b01 << 3) | mask
  let rem = data << 10
  for (let i = 14; i >= 10; i--) {
    if (((rem >>> i) & 1) !== 0) {
      rem ^= 0x537 << (i - 10)
    }
  }
  return ((data << 10) | rem) ^ 0x5412
}

function computeVersionBits(version: number): number {
  let rem = version << 12
  for (let i = 17; i >= 12; i--) {
    if (((rem >>> i) & 1) !== 0) {
      rem ^= 0x1f25 << (i - 12)
    }
  }
  return (version << 12) | rem
}

function applyMaskCondition(mask: number, row: number, col: number): boolean {
  switch (mask) {
    case 0:
      return (row + col) % 2 === 0
    case 1:
      return row % 2 === 0
    case 2:
      return col % 3 === 0
    case 3:
      return (row + col) % 3 === 0
    case 4:
      return (Math.floor(row / 2) + Math.floor(col / 3)) % 2 === 0
    case 5:
      return ((row * col) % 2) + ((row * col) % 3) === 0
    case 6:
      return (((row * col) % 2) + ((row * col) % 3)) % 2 === 0
    default:
      return (((row + col) % 2) + ((row * col) % 3)) % 2 === 0
  }
}

function evaluatePenalty(modules: boolean[][]): number {
  const size = modules.length
  let penalty = 0

  // Rule 1: 5+ consecutive modules of the same color in rows and columns
  for (let r = 0; r < size; r++) {
    let runColor = modules[r][0]
    let runLen = 1
    for (let c = 1; c < size; c++) {
      if (modules[r][c] === runColor) {
        runLen++
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5)
        runColor = modules[r][c]
        runLen = 1
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5)
  }
  for (let c = 0; c < size; c++) {
    let runColor = modules[0][c]
    let runLen = 1
    for (let r = 1; r < size; r++) {
      if (modules[r][c] === runColor) {
        runLen++
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5)
        runColor = modules[r][c]
        runLen = 1
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5)
  }

  // Rule 2: 2x2 blocks of the same color
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const color = modules[r][c]
      if (modules[r][c + 1] === color && modules[r + 1][c] === color && modules[r + 1][c + 1] === color) {
        penalty += 3
      }
    }
  }

  // Rule 4: dark module balance
  let dark = 0
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (modules[r][c]) dark++
    }
  }
  const percent = (dark * 100) / (size * size)
  const k = Math.floor(Math.abs(percent - 50) / 5)
  penalty += k * 10
  return penalty
}

export interface QrMatrix {
  version: number
  size: number
  modules: boolean[][]
}

export function encodeQrMatrix(text: string): QrMatrix {
  const bytes = new TextEncoder().encode(text)
  const spec = selectVersion(bytes.length)
  const size = spec.version * 4 + 17
  const dataCodewords = encodeDataCodewords(bytes, spec)
  const allCodewords = interleaveCodewords(dataCodewords, spec)

  const baseModules: boolean[][] = Array.from({ length: size }, () => Array<boolean>(size).fill(false))
  const isFunction: boolean[][] = Array.from({ length: size }, () => Array<boolean>(size).fill(false))

  const setFn = (r: number, c: number, dark: boolean) => {
    if (r < 0 || r >= size || c < 0 || c >= size) return
    baseModules[r][c] = dark
    isFunction[r][c] = true
  }

  // Timing patterns
  for (let i = 0; i < size; i++) {
    setFn(6, i, i % 2 === 0)
    setFn(i, 6, i % 2 === 0)
  }

  // 3 Finder patterns + 1-module white separators
  const drawFinder = (topRow: number, leftCol: number) => {
    for (let dy = -1; dy <= 7; dy++) {
      for (let dx = -1; dx <= 7; dx++) {
        const dist = Math.max(Math.abs(dx - 3), Math.abs(dy - 3))
        const dark = dist !== 2 && dist !== 4
        setFn(topRow + dy, leftCol + dx, dark)
      }
    }
  }
  drawFinder(0, 0)
  drawFinder(0, size - 7)
  drawFinder(size - 7, 0)

  // Alignment patterns
  const centers = spec.alignments
  for (let i = 0; i < centers.length; i++) {
    for (let j = 0; j < centers.length; j++) {
      const skipCorner =
        (i === 0 && j === 0) || (i === 0 && j === centers.length - 1) || (i === centers.length - 1 && j === 0)
      if (skipCorner) continue
      const cr = centers[i]
      const cc = centers[j]
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const dist = Math.max(Math.abs(dx), Math.abs(dy))
          setFn(cr + dy, cc + dx, dist !== 1)
        }
      }
    }
  }

  // Reserve format info areas & dark module
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      setFn(8, i, false)
      setFn(i, 8, false)
    }
  }
  for (let i = 0; i < 8; i++) {
    setFn(8, size - 1 - i, false)
    if (i < 7) setFn(size - 1 - i, 8, false)
  }
  setFn(size - 8, 8, true)

  // Version info (V7+)
  if (spec.version >= 7) {
    const bits = computeVersionBits(spec.version)
    for (let i = 0; i < 18; i++) {
      const dark = ((bits >>> i) & 1) !== 0
      const a = size - 11 + (i % 3)
      const b = Math.floor(i / 3)
      setFn(a, b, dark)
      setFn(b, a, dark)
    }
  }

  // Place data + EC bits in zigzag columns right-to-left
  let bitIdx = 0
  const totalBits = allCodewords.length * 8
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5
    const upward = ((right + 1) & 2) === 0
    for (let vert = 0; vert < size; vert++) {
      const row = upward ? size - 1 - vert : vert
      for (let j = 0; j < 2; j++) {
        const col = right - j
        if (!isFunction[row][col]) {
          let dark = false
          if (bitIdx < totalBits) {
            dark = ((allCodewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1) !== 0
            bitIdx++
          }
          baseModules[row][col] = dark
        }
      }
    }
  }

  const writeFormatInfo = (grid: boolean[][], mask: number) => {
    const bits = computeFormatBits(mask)
    for (let i = 0; i <= 5; i++) grid[8][i] = ((bits >>> i) & 1) !== 0
    grid[8][7] = ((bits >>> 6) & 1) !== 0
    grid[8][8] = ((bits >>> 7) & 1) !== 0
    grid[7][8] = ((bits >>> 8) & 1) !== 0
    for (let i = 9; i < 15; i++) grid[14 - i][8] = ((bits >>> i) & 1) !== 0

    for (let i = 0; i < 8; i++) grid[8][size - 1 - i] = ((bits >>> i) & 1) !== 0
    for (let i = 8; i < 15; i++) grid[size - 15 + i][8] = ((bits >>> i) & 1) !== 0
    grid[size - 8][8] = true
  }

  // Evaluate all 8 standard masks and pick the lowest-penalty grid
  let bestModules = baseModules
  let bestPenalty = Number.POSITIVE_INFINITY
  for (let mask = 0; mask < 8; mask++) {
    const candidate = baseModules.map((row, r) =>
      row.map((val, c) => (!isFunction[r][c] && applyMaskCondition(mask, r, c) ? !val : val)),
    )
    writeFormatInfo(candidate, mask)
    const penalty = evaluatePenalty(candidate)
    if (penalty < bestPenalty) {
      bestPenalty = penalty
      bestModules = candidate
    }
  }

  return { version: spec.version, size, modules: bestModules }
}

/**
 * Formats a wallet-compatible payment URI for QR scanning.
 * Native UTXO / Solana / TON transfers include amount and memo parameters;
 * EVM / Tron / Ripple / token transfers use the raw deposit address for broadest wallet compatibility.
 */
export function buildPaymentUri(params: {
  blockchain: Blockchain
  token: Token
  address: string
  amount: string
  memo?: string | null
}): string {
  const { blockchain, token, address, amount, memo } = params
  if (blockchain === Blockchain.Bitcoin && token === Token.BTC) {
    return `bitcoin:${address}?amount=${encodeURIComponent(amount)}`
  }
  if (blockchain === Blockchain.Litecoin && token === Token.LTC) {
    return `litecoin:${address}?amount=${encodeURIComponent(amount)}`
  }
  if (blockchain === Blockchain.Dogecoin && token === Token.DOGE) {
    return `dogecoin:${address}?amount=${encodeURIComponent(amount)}`
  }
  if (blockchain === Blockchain.Solana && token === Token.SOL) {
    return `solana:${address}?amount=${encodeURIComponent(amount)}`
  }
  if (blockchain === Blockchain.TON && token === Token.GRAM && memo) {
    return `ton://transfer/${address}?text=${encodeURIComponent(memo)}`
  }
  return address
}

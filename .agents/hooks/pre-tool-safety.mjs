import fs from "node:fs"

function readStdin() {
  try {
    return fs.readFileSync(0, "utf8")
  } catch {
    return ""
  }
}

function allow() {
  process.stdout.write(`${JSON.stringify({ decision: "allow" })}\n`)
}

function deny(reason) {
  process.stdout.write(`${JSON.stringify({ decision: "deny", reason })}\n`)
}

function forceAsk(reason) {
  process.stdout.write(`${JSON.stringify({ decision: "force_ask", reason })}\n`)
}

/**
 * Split a shell command line into top-level command segments while ignoring
 * separators that appear inside single or double quotes.
 */
function splitSegments(commandLine) {
  const segments = []
  let current = ""
  let inSingle = false
  let inDouble = false
  let escaped = false

  for (let i = 0; i < commandLine.length; i += 1) {
    const ch = commandLine[i]
    if (escaped) {
      current += ch
      escaped = false
      continue
    }
    if (ch === "\\" && !inSingle) {
      current += ch
      escaped = true
      continue
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle
      current += ch
      continue
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble
      current += ch
      continue
    }
    if (!inSingle && !inDouble) {
      if (ch === ";" || ch === "\n") {
        segments.push(current)
        current = ""
        continue
      }
      if ((ch === "&" || ch === "|") && commandLine[i + 1] === ch) {
        segments.push(current)
        current = ""
        i += 1
        continue
      }
    }
    current += ch
  }
  if (current) {
    segments.push(current)
  }
  return segments
}

function stripLeadingEnvVars(segment) {
  return segment.trim().replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|[^\s]+)\s+)+/, "")
}

function checkSegment(rawSegment) {
  const seg = stripLeadingEnvVars(rawSegment)
  if (!seg) {
    return null
  }

  // 1. Protect persistent dev PostgreSQL volume from `docker compose ... down -v/--volumes`.
  if (/\bdocker\s+compose\b/.test(seg) && /\bdown\b/.test(seg) && /(?:^|\s)(?:-v|--volumes)(?:\s|$)/.test(seg)) {
    return "Blocked `docker compose down` with `-v`/`--volumes` to protect persistent PostgreSQL volumes."
  }

  // 2. Require `--env-file` when invoking docker compose directly on dev-docker-compose.yaml.
  if (
    /^docker\s+compose\b/.test(seg) &&
    /\bdev-docker-compose\.yaml\b/.test(seg) &&
    !/(?:^|\s)--env-file(?:=|\s)/.test(seg)
  ) {
    return "Direct `docker compose` with `dev-docker-compose.yaml` requires `--env-file`. Use `pnpm dev:stack:*` instead."
  }

  // 3. Block hook bypass flags on git commit / git push (only match `-n` on `git commit`).
  if (/^git\s+commit\b/.test(seg) && /(?:^|\s)(?:--no-verify|-n)(?:\s|$)/.test(seg)) {
    return "Blocked `git commit` with `--no-verify` or `-n`. Fix hook checks instead of bypassing them."
  }
  if (/^git\s+push\b/.test(seg) && /(?:^|\s)--no-verify(?:\s|$)/.test(seg)) {
    return "Blocked `git push` with `--no-verify`. Fix hook checks instead of bypassing them."
  }

  // 4. Enforce pnpm over forbidden package managers at command boundaries.
  if (/^npm\s+(?:install|ci|run|test|exec)\b/.test(seg)) {
    return "Use `pnpm` instead of `npm` in this repository."
  }
  if (/^npx(?:\s|$)/.test(seg)) {
    return "Use `pnpm exec` or `pnpm dlx` instead of `npx` in this repository."
  }
  if (/^yarn(?:\s|$)/.test(seg)) {
    return "Use `pnpm` instead of `yarn` in this repository."
  }
  if (/^bun(?:\s|$)/.test(seg)) {
    return "Use `pnpm` instead of `bun` in this repository."
  }

  // 5. Protect `settings.yaml` (without matching `dev-settings.yaml` or `settings.example.yaml`).
  if (
    /^rm\b/.test(seg) &&
    /(?:^|[\s/])settings\.yaml(?:\s|$)/.test(seg) &&
    !/(?:dev-settings|settings\.example)\.yaml/.test(seg)
  ) {
    return "Blocked destructive removal of `settings.yaml`."
  }
  if (/>\s*(?:\.\/)?settings\.yaml(?:\s|$)/.test(seg)) {
    return "Blocked redirection truncating `settings.yaml`."
  }

  // 6. Block direct raw ssh/scp commands in favor of audited pnpm ops:* scripts.
  if (/^ssh(?:\s|$)/.test(seg) || /^scp(?:\s|$)/.test(seg)) {
    return "Direct ssh/scp commands are blocked by workspace policy. Use audited `pnpm ops:*` scripts (`ops:status`, `ops:logs`, `ops:sql`, `ops:deploy`) instead."
  }

  return null
}

function checkForceAskSegment(rawSegment) {
  const seg = stripLeadingEnvVars(rawSegment)
  if (!seg) {
    return null
  }

  if (/\bpnpm\s+(?:run\s+)?ops:deploy(?:\s|$)/.test(seg) && !/(?:^|\s)--local(?:\s|$)/.test(seg)) {
    return "Production deployment (`ops:deploy`) requires explicit confirmation."
  }
  if (/\bpnpm\s+(?:run\s+)?ops:restore(?:\s|$)/.test(seg)) {
    return "Production database/media restore (`ops:restore`) requires explicit confirmation."
  }
  if (/\bpnpm\s+(?:run\s+)?ops:prune(?:\s|$)/.test(seg)) {
    return "Production Restic backup prune (`ops:prune`) requires explicit confirmation."
  }
  if (/\bpnpm\s+(?:run\s+)?ops:cleanup(?:\s|$)/.test(seg)) {
    return "Production Docker image cleanup (`ops:cleanup`) requires explicit confirmation."
  }
  if (/\bpnpm\s+(?:run\s+)?ops:setup(?:\s|$)/.test(seg)) {
    return "Production server provisioning (`ops:setup`) requires explicit confirmation."
  }
  if (/\bpnpm\s+(?:run\s+)?ops:sql\b/.test(seg) && /(?:^|\s)--apply(?:\s|$)/.test(seg)) {
    return "Applying mutating SQL to production (`ops:sql --apply`) requires explicit confirmation."
  }

  return null
}

function main() {
  const raw = readStdin().trim()
  if (!raw) {
    allow()
    return
  }
  const payload = JSON.parse(raw)
  const commandLine = payload?.toolCall?.args?.CommandLine
  if (typeof commandLine !== "string" || !commandLine.trim()) {
    allow()
    return
  }

  const segments = splitSegments(commandLine)
  for (const segment of segments) {
    const reason = checkSegment(segment)
    if (reason) {
      deny(reason)
      return
    }
  }

  for (const segment of segments) {
    const reason = checkForceAskSegment(segment)
    if (reason) {
      forceAsk(reason)
      return
    }
  }

  allow()
}

try {
  main()
} catch {
  allow()
}

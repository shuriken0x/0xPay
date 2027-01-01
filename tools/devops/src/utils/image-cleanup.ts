import { shellSingleQuote } from "./shell"

/**
 * Generates a POSIX `sh` script that prunes older unused Docker image tags for the given repositories
 * while keeping the newest `keepCount` unique tags per repository and never removing images referenced
 * by any existing container (running or stopped).
 */
export function buildImageCleanupCommand(repos: string[], keepCount = 5): string {
  if (!Number.isInteger(keepCount) || keepCount < 1) {
    throw new RangeError(`keepCount must be an integer >= 1, received ${keepCount}`)
  }

  const quotedRepos = repos.map((repo) => shellSingleQuote(repo)).join(" ")

  const lines = [
    "set -eu",
    'in_use=""',
    "for img in $(docker ps -a --format '{{.Image}}' 2>/dev/null || true); do",
    "  id=$(docker image inspect --format '{{.Id}}' \"$img\" 2>/dev/null || true)",
    '  if [ -n "$id" ]; then',
    '    in_use="$in_use $id"',
    "  fi",
    '  in_use="$in_use $img"',
    "done",
    "removed=0",
  ]

  if (quotedRepos.length > 0) {
    lines.push(
      `for repo in ${quotedRepos}; do`,
      '  seen=""',
      "  count=0",
      "  refs=$(docker images --format '{{.CreatedAt}}\\t{{.Repository}}:{{.Tag}}' \"$repo\" 2>/dev/null | grep -v ':<none>$' | sort -r | cut -f2 || true)",
      "  for ref in $refs; do",
      '    case " $seen " in',
      '      *" $ref "*) continue ;;',
      "    esac",
      '    seen="$seen $ref"',
      "    count=$((count + 1))",
      `    if [ "$count" -le ${keepCount} ]; then`,
      "      continue",
      "    fi",
      "    ref_id=$(docker image inspect --format '{{.Id}}' \"$ref\" 2>/dev/null || true)",
      "    skip=0",
      '    case " $in_use " in',
      '      *" $ref "*) skip=1 ;;',
      "    esac",
      '    if [ -n "$ref_id" ]; then',
      '      case " $in_use " in',
      '        *" $ref_id "*) skip=1 ;;',
      "      esac",
      "    fi",
      '    if [ "$skip" -eq 0 ]; then',
      '      if docker image rm "$ref" >/dev/null 2>&1; then',
      "        removed=$((removed + 1))",
      "      fi",
      "    fi",
      "  done",
      "done",
    )
  }

  lines.push(
    "docker image prune -f >/dev/null 2>&1 || true",
    `echo "image-cleanup: removed=$removed kept_limit=${keepCount}"`,
  )

  return lines.join("\n")
}

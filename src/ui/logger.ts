import pc from "picocolors"

/**
 * Regexes used by {@link maskSecrets} to redact credentials in log output.
 */
const SENSITIVE_PATTERNS = [
  /Bearer\s+[A-Za-z0-9._-]+/gi,
  /(?:token|key|secret|password|dsn|uri|api[_-]?key)[=:]\s*["']?[^\s"',}]+/gi,
  /[a-z][a-z0-9+.-]*:\/\/[^\s/]*:[^\s/]+@[^\s]+/gi,
  /sntrys_[A-Za-z0-9]+/g,
  /phc_[A-Za-z0-9]+/g,
  /re_[A-Za-z0-9]+/g,
]

/**
 * Masks sensitive tokens and secrets in a log message.
 */
export function maskSecrets(message: string): string {
  let masked = message
  for (const pattern of SENSITIVE_PATTERNS) {
    masked = masked.replace(pattern, (match) => {
      if (match.length <= 8) {
        return "****"
      }
      const prefix = match.slice(0, Math.min(6, Math.floor(match.length / 3)))
      return `${prefix}${"*".repeat(Math.min(match.length - prefix.length, 24))}`
    })
  }
  return masked
}

let muted = false

/**
 * Console logger that masks secrets before printing.
 */
export const logger = {
  async quietly<T>(task: () => Promise<T>): Promise<T> {
    muted = true
    try {
      return await task()
    } finally {
      muted = false
    }
  },

  info(message: string): void {
    console.log(pc.cyan("ℹ"), maskSecrets(message))
  },

  success(message: string): void {
    if (muted) {
      return
    }
    console.log(pc.green("✔"), maskSecrets(message))
  },

  warn(message: string): void {
    console.log(pc.yellow("⚠"), maskSecrets(message))
  },

  error(message: string): void {
    console.error(pc.red("✖"), maskSecrets(message))
  },

  step(step: number, total: number, message: string): void {
    console.log(pc.bold(pc.blue(`[${step}/${total}]`)), maskSecrets(message))
  },

  debug(message: string): void {
    if (process.env.DEBUG === "1" || process.env.BOOTSTRAP_DEBUG === "1") {
      console.log(pc.dim("…"), maskSecrets(message))
    }
  },

  table(rows: Array<Record<string, string>>): void {
    if (rows.length === 0) {
      return
    }
    const keys = Object.keys(rows[0]!)
    const widths = keys.map((key) =>
      Math.max(key.length, ...rows.map((row) => String(row[key] ?? "").length)),
    )
    const header = keys.map((key, i) => key.padEnd(widths[i]!)).join("  ")
    const divider = widths.map((w) => "-".repeat(w)).join("  ")
    console.log(pc.bold(header))
    console.log(divider)
    for (const row of rows) {
      const line = keys
        .map((key, i) => String(row[key] ?? "").padEnd(widths[i]!))
        .join("  ")
      console.log(maskSecrets(line))
    }
  },
}

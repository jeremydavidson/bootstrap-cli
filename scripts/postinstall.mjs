import { spawnSync } from "node:child_process"
import { existsSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const entry = join(root, "dist", "install-command.js")

if (existsSync(entry)) {
  const result = spawnSync(process.execPath, [entry], { stdio: "inherit" })
  if (result.status) {
    process.exit(result.status)
  }
}

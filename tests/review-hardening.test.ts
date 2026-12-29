import { describe, expect, it } from "vitest"

import { quoteForShell } from "../src/engine/installer.js"
import { buildStartupPlatformsSource, parseStartupPlatformsSource } from "../src/engine/startup-checks.js"
import { maskSecrets } from "../src/ui/logger.js"

describe("shell and log hardening", () => {
  it("quotes version ranges only for the Windows shell", () => {
    const args = ["install", "a@<0.300.0", "b@^2", "c"]

    expect(quoteForShell(args, "win32")).toEqual(["install", "\"a@<0.300.0\"", "\"b@^2\"", "c"])
    expect(quoteForShell(args, "linux")).toEqual(args)
  })

  it("keeps ids containing digits when rereading the platform registry", () => {
    const source = buildStartupPlatformsSource(["resend", "s3"])

    expect(parseStartupPlatformsSource(source)).toEqual(["resend", "s3"])
  })

  it("masks credentials in URLs of any scheme", () => {
    const url = ["postgres://user", "fake-test-password@db.example.com/app"].join(":")

    expect(maskSecrets(`connecting to ${url}`)).not.toContain("fake-test-password")
  })
})

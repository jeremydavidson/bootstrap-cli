import { existsSync, mkdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"

import {
  Project,
  type SourceFile,
  SyntaxKind,
} from "ts-morph"

import { logger } from "../ui/logger.js"
import { resolveNextRouterLayout } from "./next-app.js"

/**
 * Creates a ts-morph project scoped to the target directory.
 */
export function createProject(targetDir: string): Project {
  const tsConfigPath = join(targetDir, "tsconfig.json")
  if (existsSync(tsConfigPath)) {
    return new Project({
      tsConfigFilePath: tsConfigPath,
      skipAddingFilesFromTsConfig: false,
    })
  }
  return new Project({
    compilerOptions: {
      jsx: 4,
      allowJs: true,
      esModuleInterop: true,
    },
  })
}

/**
 * Candidate Node entry filenames when resolving a project entrypoint.
 */
const NODE_ENTRYPOINTS = [
  "src/index.ts",
  "src/index.tsx",
  "src/main.ts",
  "src/main.tsx",
]

/**
 * Resolves a Next.js layout or pages entry, then a common Node entrypoint.
 * Root app/ wins over src/app, matching Next.js. pageExtensions from next.config.* are honored.
 */
export function findEntrypoint(targetDir: string): string | undefined {
  const entryFile = resolveNextRouterLayout(targetDir).entryFile
  if (entryFile) {
    return join(targetDir, entryFile)
  }
  for (const relativePath of NODE_ENTRYPOINTS) {
    const full = join(targetDir, relativePath)
    if (existsSync(full)) {
      return full
    }
  }
  return undefined
}

/**
 * Ensures a named import exists on a source file.
 */
export function ensureNamedImport(
  sourceFile: SourceFile,
  moduleSpecifier: string,
  namedImports: string[],
): void {
  const existing = sourceFile.getImportDeclaration(moduleSpecifier)
  if (existing) {
    const current = new Set(
      existing.getNamedImports().map((ni) => ni.getName()),
    )
    for (const name of namedImports) {
      if (!current.has(name)) {
        existing.addNamedImport(name)
      }
    }
    return
  }
  sourceFile.addImportDeclaration({
    moduleSpecifier,
    namedImports,
  })
}

/**
 * Ensures a default import exists on a source file.
 */
export function ensureDefaultImport(
  sourceFile: SourceFile,
  moduleSpecifier: string,
  defaultImport: string,
): void {
  const existing = sourceFile.getImportDeclaration(moduleSpecifier)
  if (existing) {
    if (!existing.getDefaultImport()) {
      existing.setDefaultImport(defaultImport)
    }
    return
  }
  sourceFile.addImportDeclaration({
    moduleSpecifier,
    defaultImport,
  })
}

/**
 * Wraps the default export JSX element with a provider component.
 * Falls back to inserting an initialization call near the top of the file.
 */
export function wrapWithProvider(
  sourceFile: SourceFile,
  providerName: string,
  props?: Record<string, string>,
): boolean {
  const exportAssignment = sourceFile.getDefaultExportSymbol()
  if (!exportAssignment) {
    return false
  }

  const declarations = exportAssignment.getDeclarations()
  for (const decl of declarations) {
    const text = decl.getText()
    if (text.includes(`<${providerName}`)) {
      logger.debug(`${providerName} already present in ${sourceFile.getFilePath()}`)
      return true
    }
  }

  const functionDecls = sourceFile.getFunctions()
  for (const fn of functionDecls) {
    if (!fn.isDefaultExport()) {
      continue
    }
    const body = fn.getBody()
    if (!body || !body.isKind(SyntaxKind.Block)) {
      continue
    }
    const returnStmt = body.getStatements().find((s) => s.isKind(SyntaxKind.ReturnStatement))
    if (!returnStmt || !returnStmt.isKind(SyntaxKind.ReturnStatement)) {
      continue
    }
    const expr = returnStmt.getExpression()
    if (!expr) {
      continue
    }
    const propString = props
      ? Object.entries(props)
        .map(([k, v]) => `${k}={${v}}`)
        .join(" ")
      : ""
    const spacer = propString ? ` ${propString}` : ""
    const wrapped = `(\n    <${providerName}${spacer}>\n      ${expr.getText()}\n    </${providerName}>\n  )`
    returnStmt.replaceWithText(`return ${wrapped}`)
    return true
  }

  return false
}

/**
 * Writes a boilerplate file if it does not already exist.
 */
export function writeBoilerplate(
  targetDir: string,
  relativePath: string,
  contents: string,
  overwrite = false,
): string {
  const fullPath = join(targetDir, relativePath)
  if (existsSync(fullPath) && !overwrite) {
    logger.debug(`Skipping existing file ${relativePath}`)
    return fullPath
  }
  mkdirSync(dirname(fullPath), { recursive: true })
  writeFileSync(fullPath, contents, "utf8")
  logger.success(`Wrote ${relativePath}`)
  return fullPath
}

/**
 * Injects an initialization statement into a source file if missing.
 */
export function ensureInitCall(
  sourceFile: SourceFile,
  statement: string,
  marker: string,
): void {
  const fullText = sourceFile.getFullText()
  if (fullText.includes(marker)) {
    logger.debug(`Init marker "${marker}" already present`)
    return
  }
  sourceFile.insertStatements(sourceFile.getImportDeclarations().length, statement)
}

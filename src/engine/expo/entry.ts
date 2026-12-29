import { Project, SyntaxKind } from "ts-morph"

/**
 * Rewrites an app entry so its default export is wrapped by withBootstrap.
 *
 * @param source - Current entry file text.
 * @param providersModule - Import specifier of the providers module.
 * @returns New file text, the same text when already wrapped, or undefined when
 * the default export has a shape that cannot be wrapped safely.
 */
export function wrapDefaultExport(source: string, providersModule: string): string | undefined {
  if (source.includes("withBootstrap(")) {
    return source
  }
  const project = new Project({ useInMemoryFileSystem: true })
  const file = project.createSourceFile("entry.tsx", source)
  let name: string | undefined

  const declaration = [...file.getFunctions(), ...file.getClasses()]
    .find((candidate) => candidate.isDefaultExport())
  if (declaration) {
    name = declaration.getName() ?? "BootstrapInnerRoot"
    if (!declaration.getName()) {
      declaration.rename(name)
    }
    declaration.setIsDefaultExport(false)
    declaration.setIsExported(false)
  } else {
    const assignment = file.getExportAssignment((candidate) => !candidate.isExportEquals())
    if (!assignment) {
      return undefined
    }
    const expression = assignment.getExpression()
    const index = assignment.getChildIndex()
    if (expression.isKind(SyntaxKind.Identifier)) {
      name = expression.getText()
      assignment.remove()
    } else {
      name = "BootstrapInnerRoot"
      const text = expression.getText()
      assignment.remove()
      file.insertStatements(index, `const ${name} = ${text}`)
    }
  }

  file.addImportDeclaration({ moduleSpecifier: providersModule, namedImports: ["withBootstrap"] })
  file.addStatements(`\nexport default withBootstrap(${name})`)
  return `${file.getFullText().trimEnd()}\n`
}

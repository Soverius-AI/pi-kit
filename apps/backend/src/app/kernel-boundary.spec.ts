import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * ADR-0034 point 3: the shared kernel imports no domain. A kernel file may import another kernel folder (and `app/`'s
 * config), and may name a domain's types, since those leave no `require` behind; a value, a class or a side effect
 * from a domain folder is a finding. `app/` is the composition root that imports every module, so it is a target here, not a source.
 */
const KERNEL = ['pi', 'db', 'secrets', 'contract', 'desktop'];
const MAY_IMPORT = new Set([...KERNEL, 'app']);
const src = resolve(import.meta.dirname, '..');

/** The specifiers a file loads when it runs: imports and re-exports that are not type-only, `import()` and `require()`. */
function runtimeImports(fileName: string, text: string): string[] {
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause;
      const bindings = clause?.namedBindings;
      const typeOnly =
        !!clause &&
        (clause.phaseModifier === ts.SyntaxKind.TypeKeyword ||
          (!clause.name &&
            !!bindings &&
            ts.isNamedImports(bindings) &&
            bindings.elements.length > 0 &&
            bindings.elements.every((element) => element.isTypeOnly)));
      if (!typeOnly) found.push(node.moduleSpecifier.text);
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.exportClause;
      const typeOnly =
        node.isTypeOnly ||
        (!!clause &&
          ts.isNamedExports(clause) &&
          clause.elements.length > 0 &&
          clause.elements.every((element) => element.isTypeOnly));
      if (!typeOnly) found.push(node.moduleSpecifier.text);
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      !node.isTypeOnly &&
      ts.isExternalModuleReference(node.moduleReference) &&
      ts.isStringLiteral(node.moduleReference.expression)
    ) {
      found.push(node.moduleReference.expression.text);
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === 'require')) &&
      node.arguments[0] &&
      ts.isStringLiteralLike(node.arguments[0])
    ) {
      found.push(node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** The top folder of `src/` a relative specifier lands in; undefined for packages and paths outside `src/`. */
function folderOf(fileName: string, specifier: string): string | undefined {
  if (!specifier.startsWith('.')) return undefined;
  const target = relative(src, resolve(dirname(fileName), specifier));
  if (target.startsWith('..')) return undefined;
  return target.split(sep)[0];
}

function sourcesOf(folder: string): string[] {
  return readdirSync(join(src, folder), { recursive: true, encoding: 'utf8' })
    .filter((name) => name.endsWith('.ts') && !name.endsWith('.spec.ts') && !name.endsWith('.d.ts'))
    .map((name) => join(src, folder, name));
}

describe('the shared kernel (ADR-0034)', () => {
  it('tells runtime imports from type-only ones', () => {
    const file = join(src, 'pi', 'example.ts');
    const text = [
      "import type { A } from '../rooms/a';",
      "import { type B, type C } from '../rooms/b';",
      "export type { D } from '../rooms/d';",
      "import { E, type F } from '../setup/e';",
      "import '../mcp/side-effect';",
      "export * from '../coordination/all';",
      "export { G } from '../bg-agents/g';",
      "const lazy = () => import('../agui/lazy');",
      "type H = typeof import('../threads/h');",
      "import { I } from './own';",
      "import { J } from '../db/j';",
      "import { K } from '@pi-kit/protocol';",
    ].join('\n');
    const domains = runtimeImports(file, text)
      .map((specifier) => folderOf(file, specifier))
      .filter((folder) => folder !== undefined && !MAY_IMPORT.has(folder));
    expect(domains).toEqual(['setup', 'mcp', 'coordination', 'bg-agents', 'agui']);
  });

  it.each(KERNEL)('%s/ loads no domain folder at run time', (folder) => {
    const files = sourcesOf(folder);
    expect(files.length).toBeGreaterThan(0);
    const findings = files.flatMap((fileName) =>
      runtimeImports(fileName, readFileSync(fileName, 'utf8')).flatMap((specifier) => {
        const target = folderOf(fileName, specifier);
        return target !== undefined && !MAY_IMPORT.has(target) ? [`${relative(src, fileName)} -> ${specifier}`] : [];
      }),
    );
    expect(findings).toEqual([]);
  });
});

it('keeps engine adapters independent of the AG-UI host and sibling adapters (ADR-0002)', () => {
  const agui = join(src, 'agui');
  const findings: string[] = [];
  for (const file of sourcesOf('agui/engines')) {
    const owner = relative(agui, file).split(sep)[1];
    for (const specifier of runtimeImports(file, readFileSync(file, 'utf8'))) {
      if (!specifier.startsWith('.')) continue;
      const [folder, adapter] = relative(agui, resolve(dirname(file), specifier)).split(sep);
      if (folder === '..' || folder === 'run-input') continue;
      // A sibling's directory import can also resolve to its index file.
      if (folder === 'engines' && (adapter === 'engine-registry' || adapter === owner)) continue;
      findings.push(`${relative(src, file)} -> ${specifier}`);
    }
  }
  expect(findings).toEqual([]);
});

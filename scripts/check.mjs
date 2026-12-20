// pnpm run check
//
// The i18n, format (Angular templates, then prettier for everything else) and icon checks, the scripts' own tests and tooling lint, then build, lint and unit tests of every
// project, then the OpenAPI document and SDK (doc/api/openapi.yaml) regenerated from the built backend and diffed against the committed files. With CHECK_E2E=1 the Playwright end-to-end tests run
// last (`pnpm run e2e`: they start dev:web against a local model, so the default check stays fast and needs no model).
//
// Group names as arguments run only those groups (`node scripts/check.mjs files`, `build`, `lint`, `test`), which is how .github/workflows/check.yml splits the check into parallel jobs.
// With CHECK_BASE set to a commit, build, lint and test cover only the projects that changed since that commit and the projects that depend on them.
import { spawnSync } from 'node:child_process';

const scope = process.env.CHECK_BASE ? ['affected', `--base=${process.env.CHECK_BASE}`, '--head=HEAD'] : ['run-many'];
const groups = {
  files: [
    ['pnpm', ['run', 'check:i18n']],
    ['pnpm', ['run', 'check:format']],
    ['pnpm', ['run', 'check:prettier']],
    ['pnpm', ['run', 'check:icons']],
    [
      'node',
      [
        '--test',
        'scripts/dependency-contract.spec.mjs',
        'scripts/natives.spec.mjs',
        'scripts/mac-signing.spec.mjs',
        'scripts/mac-notarization.spec.mjs',
        'scripts/release-targets.spec.mjs',
        'scripts/dev-builder.spec.mjs',
        'scripts/e2e-world.spec.mjs',
        'infra/workspace/install-workspace.spec.mjs',
      ],
    ],
    ['pnpm', ['run', 'lint:tooling']],
  ],
  build: [
    ['pnpm', ['exec', 'nx', ...scope, '-t', 'build', '--output-style=static']],
    ['pnpm', ['exec', 'nx', 'run', 'backend:build', '--output-style=static']],
    ['node', ['scripts/api-openapi.mjs', '--check', '--skip-build']],
  ],
  // The inferred ESLint target also covers Nest/desktop/Node projects without a legacy Angular `lint` target.
  lint: [['pnpm', ['exec', 'nx', ...scope, '-t', 'eslint:lint', '--output-style=static']]],
  test: [['pnpm', ['exec', 'nx', ...scope, '-t', 'test', '--output-style=static']]],
  e2e: [['pnpm', ['run', 'e2e']]],
};
const asked = process.argv.slice(2);
const names = asked.length
  ? asked
  : ['files', 'build', 'lint', 'test', ...(process.env.CHECK_E2E === '1' ? ['e2e'] : [])];
const unknown = names.filter((name) => !groups[name]);
if (unknown.length) {
  console.error(`Unknown check group: ${unknown.join(', ')}. Groups: ${Object.keys(groups).join(', ')}`);
  process.exit(2);
}
for (const [command, args] of names.flatMap((name) => groups[name])) {
  console.log(`\n> ${command} ${args.join(' ')}`);
  const { status } = spawnSync(command, args, { stdio: 'inherit' });
  if (status !== 0) process.exit(status ?? 1);
}
if (!asked.length && !names.includes('e2e'))
  console.log('\n(end-to-end tests skipped; CHECK_E2E=1 pnpm run check includes them)');

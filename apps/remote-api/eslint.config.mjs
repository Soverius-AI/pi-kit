import baseConfig from '../../eslint.config.mjs';

const postgres = {
  name: 'postgres',
  message: 'Only src/database opens PostgreSQL connections. Inject CloudDatabase instead.',
};
const exported = [
  'identity/(?:access|account-removals|oidc|remote-principal|cloud-accounts|session-records)\\.service',
  'identity/(?:cloud-credentials|browser-session)',
  'teams/(?:teams|team-access|team-audit|team-hosts|team-members|team-policy|team-vault)\\.service',
  'hosts/host-connections\\.service',
  'credentials/git-credentials\\.service',
  'notifications/notifications\\.service',
  'runners/runners\\.service',
  'usage/usage-ledger',
  'mail/cloud-mail\\.transport',
  '[^/]+/[^/]+\\.module',
];
const crossFeature = {
  regex: `^\\.\\./(?!(?:database|app)/)(?!(?:${exported.join('|')})$)[^/]+/`,
  message:
    'A feature reaches another feature only through the services its module exports. Repositories, schemas and internals stay inside their folder.',
};

export default [
  ...baseConfig,
  {
    files: ['src/**/*.ts'],
    ignores: ['src/database/**', 'src/app/**', 'src/**/*.spec.ts', 'src/**/*.fixture.ts', 'src/**/*.schema.ts'],
    rules: {
      'no-restricted-imports': ['error', { paths: [postgres], patterns: [crossFeature] }],
    },
  },
  {
    files: ['src/app/**/*.ts', 'src/**/*.spec.ts', 'src/**/*.fixture.ts', 'src/**/*.schema.ts'],
    ignores: ['src/database/**'],
    rules: { 'no-restricted-imports': ['error', { paths: [postgres] }] },
  },
];

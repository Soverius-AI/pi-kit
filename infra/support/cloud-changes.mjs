import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export class CloudChanges {
  static paths = [
    /^apps\/remote-[^/]+\//,
    /^apps\/renderer\//,
    /^apps\/backend\/src\/(cloud-host|cloud-workspace|session-transfer|runner-work|pi|db|agui)\//,
    /^libs\/remote-[^/]+\//,
    /^libs\/shared\/remote-[^/]+\//,
    /^libs\/shared\/(runner-agent|hardened-git|service-host)\//,
    /^libs\/shared\/i18n\/src\/lib\/translations\/cloud\//,
    /^infra\//,
    /^e2e\/support\//,
    /^pnpm-lock\.yaml$/,
    /^\.github\/workflows\/cloud\.yml$/,
  ];

  static touched(files) {
    return files.some((file) => CloudChanges.paths.some((path) => path.test(file)));
  }

  static between(base, head) {
    return execFileSync('git', ['diff', '--name-only', '--no-renames', base, head], { encoding: 'utf8' })
      .split('\n')
      .filter(Boolean);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [base = 'HEAD^1', head = 'HEAD'] = process.argv.slice(2);
  console.log(`cloud=${CloudChanges.touched(CloudChanges.between(base, head))}`);
}

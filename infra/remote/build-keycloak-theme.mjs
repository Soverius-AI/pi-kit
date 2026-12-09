import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const theme = resolve(root, 'dist/apps/remote-identity/themes/pi-kit-cloud');
const designSystem = resolve(root, 'libs/shared/design-system/src');

rmSync(theme, { recursive: true, force: true });
cpSync(resolve(root, 'infra/remote/keycloak-theme/pi-kit-cloud'), theme, { recursive: true });
for (const type of ['login', 'account']) {
  const resources = resolve(theme, type, 'resources');
  mkdirSync(resolve(resources, 'img'), { recursive: true });
  mkdirSync(resolve(resources, 'fonts'), { recursive: true });
  cpSync(resolve(designSystem, 'brand/mark-gold.svg'), resolve(resources, 'img/mark-gold.svg'));
  cpSync(resolve(designSystem, 'fonts/inter-variable.woff2'), resolve(resources, 'fonts/inter-variable.woff2'));
  cpSync(resolve(designSystem, 'fonts/Inter-OFL.txt'), resolve(resources, 'fonts/Inter-OFL.txt'));
}
const loginResources = resolve(theme, 'login/resources');
cpSync(resolve(designSystem, 'sign-in.css'), resolve(loginResources, 'css/pk-sign-in-v5.css'));
cpSync(resolve(designSystem, 'icons/key-round.svg'), resolve(loginResources, 'img/key-round.svg'));
cpSync(resolve(root, 'apps/renderer/public/favicon.ico'), resolve(loginResources, 'img/favicon.ico'));

const tokens = readFileSync(resolve(designSystem, 'tokens.css'), 'utf8');
const light = tokens.match(/\[data-theme='pi-light'\]\s*(\{[^}]+\})/)?.[1];
const dark = tokens.match(/\[data-theme='pi-dark'\]\s*(\{[^}]+\})/)?.[1];
if (!light || !dark) throw new Error('The pi-kit light and dark palettes are missing.');
writeFileSync(
  resolve(theme, 'account/resources/css/pk-account-tokens.css'),
  `:root ${light}\n:root.pf-v5-theme-dark, .pf-v5-c-masthead, .pf-v5-c-page__sidebar ${dark}\n`,
);

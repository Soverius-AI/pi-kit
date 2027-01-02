import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { testDatabase, testDirectory } from '../testing';
import { MetaRepository } from '../db/meta.repository';
import { COMPUTER_USE_PACKAGE, ComputerUsePackage } from '../computer-use/computer-use-package';
import { LEARN_PACKAGE, LearnPackage } from '../learn/learn-package';
import { MEAT_PROXY_PACKAGE, MeatProxyPackage } from '../score/meat-proxy-package';

// The backend loads pi through a native `import()` that a test runner's sandbox does not offer; the test loads the same package its own way.
vi.mock('../pi/load-pi', () => ({ loadPi: () => import('@earendil-works/pi-coding-agent') }));

const ROOT = resolve(__dirname, '..', '..', '..', '..', 'packages');

const learn = {
  folder: 'pi-kit-learn',
  name: LEARN_PACKAGE,
  Package: LearnPackage,
  env: 'PI_KIT_LEARN_PACKAGE',
  extension: 'learn',
  files: ['lib/analysis.mjs', 'prompts/analyze.md', 'templates/SKILL.md'],
};
const meat = {
  folder: 'pi-kit-meat-proxy',
  name: MEAT_PROXY_PACKAGE,
  Package: MeatProxyPackage,
  env: 'PI_KIT_MEAT_PROXY_PACKAGE',
  extension: 'meat-proxy',
  files: [
    'lib/hunks.mjs',
    'lib/ledger.mjs',
    'lib/score.mjs',
    'lib/attribution.mjs',
    'lib/pipeline.mjs',
    'prompts/attribute.md',
  ],
};
const computer = {
  folder: 'pi-computer-use',
  name: COMPUTER_USE_PACKAGE,
  Package: ComputerUsePackage,
  env: 'PI_KIT_COMPUTER_USE_PACKAGE',
  extension: 'computer-use',
  files: ['lib/computer-use.mjs', 'lib/host.mjs'],
};

let base: string;
let agent: string;
let settings: string;
let meta: MetaRepository;

function ship({ folder, extension, files, env }: typeof learn | typeof meat | typeof computer, app = 'app') {
  const dir = join(base, app, 'packages', folder);
  for (const file of ['package.json', `extensions/${extension}.ts`, ...files]) {
    mkdirSync(join(dir, file, '..'), { recursive: true });
    cpSync(join(ROOT, folder, file), join(dir, file));
  }
  vi.stubEnv(env, undefined);
  vi.stubEnv(env + '_DIR', dir);
  return dir;
}

const folders = (): string[] =>
  JSON.parse(readFileSync(settings, 'utf8')).packages.map((p: string) => resolve(agent, p));
const setFolders = (...paths: string[]) => writeFileSync(settings, JSON.stringify({ packages: paths }));

beforeEach(async () => {
  base = realpathSync(testDirectory('pk-package-'));
  agent = join(base, 'agent');
  mkdirSync(agent);
  settings = join(agent, 'settings.json');
  vi.stubEnv('PI_CODING_AGENT_DIR', agent);
  meta = new MetaRepository(await testDatabase(join(base, 'data')));
});
afterEach(() => vi.unstubAllEnvs());

describe.each([learn, meat, computer])('$name', (spec) => {
  it('validates the bundled extension, installs once and respects removal in pi', async () => {
    const bundled = ship(spec);
    const manifest = JSON.parse(readFileSync(join(bundled, 'package.json'), 'utf8'));
    expect(manifest.name).toBe(spec.name);
    expect(manifest.keywords).toContain('pi-package');
    expect(manifest.pi.extensions).toEqual([`./extensions/${spec.extension}.ts`]);
    vi.stubEnv(spec.env, 'off');
    expect(await new spec.Package(meta).ensureInstalled()).toBe('off');
    expect(existsSync(settings)).toBe(false);
    vi.stubEnv(spec.env, undefined);
    const pkg = new spec.Package(meta);
    const importer = vi.spyOn(pkg, 'importer').mockImplementation((url) => import(/* @vite-ignore */ url));
    expect(await pkg.installedDir()).toBeUndefined();
    expect(await pkg.ensureInstalled()).toBe('installed');
    expect(folders()).toEqual([bundled]);
    expect(await pkg.installedDir()).toBe(bundled);
    const before = readFileSync(settings, 'utf8');
    expect(await pkg.ensureInstalled()).toBe('present');
    expect(readFileSync(settings, 'utf8')).toBe(before);
    setFolders();
    expect(await pkg.installedDir()).toBeUndefined();
    expect(await pkg.ensureInstalled()).toBe('removed-by-user');
    expect(folders()).toEqual([]);
    if (pkg instanceof MeatProxyPackage) expect(await pkg.scoring()).toBeUndefined();
    if (pkg instanceof LearnPackage) expect(await pkg.analysis()).toBeUndefined();
    if (pkg instanceof ComputerUsePackage) expect(await pkg.hostModule()).toBeUndefined();
    expect(importer).not.toHaveBeenCalled();
  });

  it('repoints a moved app to its bundled copy', async () => {
    const old = ship(spec, 'old-app');
    const bundled = ship(spec);
    const pkg = new spec.Package(meta);
    const other = ship(spec === learn ? meat : learn);
    setFolders(old, other);
    expect(await pkg.installedDir()).toBe(old);
    rmSync(join(base, 'old-app'), { recursive: true, force: true });
    expect(await pkg.ensureInstalled()).toBe('repointed');
    expect(folders().sort()).toEqual([bundled, other].sort());
    expect(await pkg.installedDir()).toBe(bundled);
  });
});

it('loads the analysis of the installed copy', async () => {
  ship(learn);
  const pkg = new LearnPackage(meta);
  pkg.importer = <T>(url: string) => import(/* @vite-ignore */ url) as Promise<T>;
  await pkg.ensureInstalled();
  const analysis = await pkg.analysis();
  expect(analysis?.parseDraftReply('---\nname: x-y\ndescription: Use when z\n---\n\nBody\n')).toMatchObject({
    ok: true,
    name: 'x-y',
  });
  expect(
    analysis?.buildAnalysisPrompt({
      threadId: 't',
      title: null,
      cwd: '/',
      prompts: ['p'],
      toolCalls: 0,
      steps: [],
      errors: [],
      checks: [],
      diff: null,
      changedLines: 0,
      commitMessage: null,
      base: null,
      head: null,
      truncated: false,
      redactions: 0,
    }).system,
  ).toContain('SKILL.md');
});

describe('meat proxy', () => {
  let pkg: MeatProxyPackage;
  let meatDir: string;
  beforeEach(() => {
    meatDir = ship(meat);
    pkg = new MeatProxyPackage(meta);
    pkg.importer = <T>(url: string) => import(/* @vite-ignore */ url) as Promise<T>;
  });
  it('regression: asks pi again only when its settings changed, so the frequent checks start no package manager', async () => {
    const pi = await import('@earendil-works/pi-coding-agent');
    const listed = vi.spyOn(pi.DefaultPackageManager.prototype, 'listConfiguredPackages');
    try {
      expect(await pkg.ensureInstalled()).toBe('installed');
      listed.mockClear();
      for (let i = 0; i < 5; i++) expect(await pkg.refresh()).toBe(true);
      expect(listed).toHaveBeenCalledTimes(1);
      setFolders();
      expect(await pkg.refresh()).toBe(false);
      expect(listed).toHaveBeenCalledTimes(2);
    } finally {
      listed.mockRestore();
    }
  });

  it('installs next to @pi-kit/learn when both start at once: neither entry is lost', async () => {
    const learnDir = ship(learn);
    const other = new LearnPackage(meta);
    expect(await Promise.all([other.ensureInstalled(), pkg.ensureInstalled()])).toEqual(['installed', 'installed']);
    expect(folders().sort()).toEqual([learnDir, meatDir].sort());
    expect(await other.installedDir()).toBe(learnDir);
    expect(await pkg.installedDir()).toBe(meatDir);
  });

  it('loads the scoring of the installed copy: the same arithmetic the extension uses', async () => {
    await pkg.ensureInstalled();
    const scoring = await pkg.scoring();
    const labels = [
      {
        id: 'a@1:1',
        file: 'a',
        header: '@@',
        label: 'specified' as const,
        input: 'first-prompt' as const,
        trace: '',
        lines: 3,
        by: 'model' as const,
      },
      {
        id: 'b@1:1',
        file: 'b',
        header: '@@',
        label: 'autonomous' as const,
        input: 'none' as const,
        trace: '',
        lines: 1,
        by: 'model' as const,
      },
    ];
    expect(scoring?.computeScores(labels)).toMatchObject({
      meat: 75,
      vibe: 25,
      line: '75 % steered: 1 of 2 hunks, 1 by the first prompt',
    });
    expect(
      scoring?.effectiveLabels({
        labels,
        corrections: { 'b@1:1': { label: 'manual', was: 'autonomous', file: 'b', header: '@@', at: 1 } },
      })[1],
    ).toMatchObject({ label: 'manual', by: 'person' });
    expect(typeof scoring?.scoreThread).toBe('function');
  });
  it('follows pi’s settings: installed, then removed, then installed again; listeners hear every change', async () => {
    const heard: boolean[] = [];
    pkg.onInstalledChange((now) => void heard.push(now));
    expect(await pkg.refresh()).toBe(false);
    await pkg.ensureInstalled();
    expect(await pkg.refresh()).toBe(true);
    expect(pkg.installedNow()).toBe(true);
    setFolders();
    expect(await pkg.refresh()).toBe(false);
    setFolders(meatDir);
    expect(await pkg.refresh()).toBe(true);
    expect(heard).toEqual([true, false, true]);
  });
});

import { english } from '@pi-kit/i18n/testing';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type {
  ExternalSession,
  ExternalSessions,
  ProjectGit,
  SetupScript,
  TrustState,
  Workspace,
  WorktreeSettings,
} from '@pi-kit/protocol';
import { provideMockApi, sessionCompact } from '@pi-kit/api';
import { EnvironmentsStore } from '@pi-kit/data-access';
import { ScoreStore, ThreadsStore } from '@pi-kit/threads/api';
import { PiSettingsStore, ProjectPageStore, SettingsStore } from '@pi-kit/settings/data';
import { settingsCatalog } from '@pi-kit/ui';
import { type OpenWorktreeRow, baseOptions, draftOf } from '@pi-kit/settings/util';
import { ProjectPage } from './project-page';
import { ProjectsSection } from './projects-section';

const settings = (over: Partial<WorktreeSettings> = {}): WorktreeSettings => ({
  root: null,
  base: null,
  setup: null,
  defaultRoot: '/home/me/.pi-kit/worktrees',
  git: true,
  start: 'worktree',
  allowBranchSwitch: true,
  carryChanges: 'ask',
  branchMode: 'named',
  branchPrefix: 'pi-kit/',
  removeFolder: 'ask',
  setupScripts: [
    { id: 'node', name: 'Node', command: 'npm ci', copy: ['.env.local'] },
    { id: 'full', name: 'Full', command: 'npm ci && npx playwright install chromium' },
  ],
  ...over,
});
const workspace = (cwd: string, over: Partial<Workspace> = {}): Workspace => ({
  cwd,
  name: cwd.split('/').pop() as string,
  lastOpenedAt: 0,
  threadCount: 3,
  collapsed: false,
  hidden: false,
  attendant: true,
  agents: false,
  branch: 'main',
  worktree: settings(),
  ...over,
});
const trust = (cwd: string, over: Partial<TrustState> = {}): TrustState => ({
  cwd,
  hasResources: true,
  status: 'trusted',
  source: 'saved',
  resources: [
    { kind: 'skill', path: '.pi/skills/a/SKILL.md' },
    { kind: 'extension', path: '.pi/extensions/x.ts' },
  ],
  ...over,
});
const session = (over: Partial<ExternalSession> = {}): ExternalSession => ({
  key: 'a'.repeat(64),
  source: 'claude-code',
  title: 'Existing conversation',
  updatedAt: 1,
  fingerprint: 'b'.repeat(64),
  status: 'new',
  importedThreadId: null,
  ...over,
});

const KIT = '/home/me/pi-kit';
const SPEC = '/home/me/form-api-spec';
const NOTES = '/home/me/notes';
const PROJECT_IDS = settingsCatalog(english)
  .filter((e) => e.section === 'projects')
  .map((e) => e.id);

describe('Settings › Projects', () => {
  const project = signal<string | undefined>(undefined);
  const searching = signal(false);
  const workspaces = signal<Workspace[]>([]);
  const folders = signal<Record<string, TrustState>>({});
  const store = {
    project,
    initialProjectTab: signal<'general' | 'sessions'>('general'),
    searching,
    workspaces,
    folders,
    settings: signal({ defaultProjectTrust: 'ask' }),
    matches: signal(new Set(PROJECT_IDS)),
    shows: (...ids: string[]) => ids.some((id) => store.matches().has(id)),
    patch: vi.fn(),
    save: vi.fn(async (work: () => Promise<unknown>) => work()),
    openProject: vi.fn((cwd: string) => project.set(cwd)),
    closeProject: vi.fn(() => project.set(undefined)),
    reviewFolder: vi.fn(async () => undefined),
  };
  const threads = {
    threads: signal([
      { id: 't1', cwd: KIT, worktree: { path: '/w/1', branch: 'a', base: 'main', exists: true } },
      { id: 't2', cwd: KIT, worktree: { path: '/w/2', branch: 'b', base: 'main', exists: true } },
    ]),
    moveProject: vi.fn(async () => undefined),
    openWorkspace: vi.fn(async () => undefined),
    findExternalSessions: vi.fn(async (): Promise<ExternalSessions> => ({ sessions: [], unavailable: [], skipped: 0 })),
    importExternalSession: vi.fn(async () => ({ id: 'imported-copy' })),
    select: vi.fn(),
  };
  const compactSession = vi.fn(async () => ({ summary: 'Context summary', tokensBefore: 1000 }));
  const score = { overview: signal(undefined), loadOverview: vi.fn(async () => undefined) };
  const environments = {
    hasPeers: signal(false),
    context: { remote: false },
    ownerName: signal<string | undefined>(undefined),
    status: () => 'online',
    ownerKind: () => 'environments.switch.thisComputer',
  };

  // The page store as the components see it.
  const scripts = signal<SetupScript[]>([]);
  const rows = signal<OpenWorktreeRow[]>([]);
  const editing = signal<{ id: string | null; name: string; command: string; copy: string } | undefined>(undefined);
  const confirming = signal<unknown>(undefined);
  const managing = signal<string | undefined>(undefined);
  const trustState = signal<TrustState | undefined>(undefined);
  const git: Pick<ProjectGit, 'branches' | 'remoteBranches'> = {
    branches: [
      { name: 'main', current: true, heldBy: null },
      { name: 'develop', current: false, heldBy: null },
    ],
    remoteBranches: ['origin/main'],
  };
  const page = {
    cwd: project,
    defaults: signal({ root: null, defaultRoot: '/home/me/.pi-kit/worktrees', start: 'worktree' }),
    loadDefaults: vi.fn(async () => undefined),
    saveDefaults: vi.fn(),
    workspace: signal<Workspace | undefined>(undefined),
    worktree: signal<WorktreeSettings | undefined>(undefined),
    trust: trustState,
    scripts,
    rows,
    baseOptions: signal(baseOptions(english, git, null)),
    worktreesLoading: signal(false),
    editing,
    editError: signal<string | undefined>(undefined),
    confirming,
    managing,
    save: vi.fn(async () => true),
    setShown: vi.fn(),
    setTrusted: vi.fn(),
    setAgents: vi.fn(),
    addScript: vi.fn(() => editing.set({ id: null, name: '', command: '', copy: '' })),
    editScript: vi.fn((id: string) => {
      const script = scripts().find((s) => s.id === id);
      if (script) editing.set(draftOf(script));
    }),
    cancelScript: vi.fn(() => editing.set(undefined)),
    setDraft: vi.fn(),
    saveScript: vi.fn(async () => true),
    makeDefaultScript: vi.fn(),
    askRemoveScript: vi.fn((id: string) => confirming.set({ kind: 'script', id })),
    removeScript: vi.fn(async () => confirming.set(undefined)),
    manage: vi.fn((id: string) => managing.set(id)),
    closeManage: vi.fn(() => {
      managing.set(undefined);
      confirming.set(undefined);
    }),
    handoff: vi.fn(() => managing.set(undefined)),
    mergeBack: vi.fn(() => managing.set(undefined)),
    askRemove: vi.fn((threadId: string) => confirming.set({ kind: 'remove', threadId, force: false })),
    removeFolder: vi.fn(async () => undefined),
    cancelConfirm: vi.fn(() => confirming.set(undefined)),
    askForget: vi.fn(() => confirming.set({ kind: 'forget' })),
    forget: vi.fn(async () => undefined),
  };

  const el = (f: { nativeElement: unknown }): HTMLElement => f.nativeElement as HTMLElement;
  const q = (root: HTMLElement, selector: string): HTMLElement => root.querySelector(selector) as HTMLElement;
  const click = (root: HTMLElement, selector: string): void => q(root, selector).click();
  const texts = (root: HTMLElement, selector: string): string[] =>
    Array.from(root.querySelectorAll(selector)).map((n) => n.textContent?.replace(/\s+/g, ' ').trim() ?? '');
  const tabs = (root: HTMLElement): string[] => texts(root, '[data-testid=project-page] [role=tab]');
  const selectTab = (f: { nativeElement: unknown; detectChanges: () => void }, name: string): void => {
    const tab = Array.from(el(f).querySelectorAll<HTMLButtonElement>('[role=tab]')).find(
      (b) => b.textContent?.trim() === name,
    ) as HTMLButtonElement;
    tab.click();
    f.detectChanges();
  };
  const key = (target: Element, value: string): KeyboardEvent => {
    const event = new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true });
    target.dispatchEvent(event);
    return event;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    threads.findExternalSessions.mockResolvedValue({ sessions: [], unavailable: [], skipped: 0 });
    compactSession.mockResolvedValue({ summary: 'Context summary', tokensBefore: 1000 });
    page.save.mockResolvedValue(true);
    vi.useFakeTimers();
    project.set(undefined);
    store.initialProjectTab.set('general');
    searching.set(false);
    environments.hasPeers.set(false);
    environments.ownerName.set(undefined);
    store.matches.set(new Set(PROJECT_IDS));
    workspaces.set([
      workspace(KIT, { threadCount: 31 }),
      workspace(SPEC, { branch: 'master', hidden: true, worktree: settings({ start: 'ask', setupScripts: [] }) }),
      workspace(NOTES, { branch: null, worktree: settings({ git: false }) }),
    ]);
    folders.set({
      [KIT]: trust(KIT),
      [SPEC]: trust(SPEC, { status: 'ask' }),
      [NOTES]: trust(NOTES, { hasResources: false, resources: [] }),
    });
    scripts.set(settings().setupScripts);
    rows.set([]);
    editing.set(undefined);
    confirming.set(undefined);
    managing.set(undefined);
    trustState.set(trust(KIT));
    page.workspace.set(workspace(KIT));
    page.worktree.set(settings());
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        { provide: SettingsStore, useValue: store },
        { provide: ProjectPageStore, useValue: page },
        { provide: ThreadsStore, useValue: threads },
        { provide: ScoreStore, useValue: score },
        { provide: EnvironmentsStore, useValue: environments },
        ...provideMockApi([[sessionCompact, compactSession, (options) => [options.path?.['id']]]]),
      ],
    });
    TestBed.overrideComponent(ProjectsSection, {
      set: { providers: [{ provide: PiSettingsStore, useValue: store }] },
    });
  });
  afterEach(() => vi.useRealTimers());

  describe('the list', () => {
    const render = () => {
      const f = TestBed.createComponent(ProjectsSection);
      f.detectChanges();
      return f;
    };

    it('has a row for every project with its trust chip, branch, path, counts and where a thread starts', () => {
      const f = render();
      const items = Array.from(el(f).querySelectorAll('[data-testid=projects-list] .pk-item'));
      expect(items.map((i) => i.getAttribute('data-project'))).toEqual(['pi-kit', 'form-api-spec', 'notes']);
      const kit = q(el(f), '[data-testid=project-pi-kit]');
      expect(texts(kit, '.nm .chip')).toEqual(['trusted', 'main']);
      expect(kit.querySelector('.ds')?.textContent?.replace(/\s+/g, ' ').trim()).toBe(
        '~/pi-kit· 31 threads· 2 worktrees· starts in a worktree· setup Node',
      );
      const spec = q(el(f), '[data-testid=project-form-api-spec]');
      expect(texts(spec, '.nm .chip')).toEqual(['waiting', 'master', 'hidden']);
      expect(spec.classList.contains('off')).toBe(true);
      expect(texts(q(el(f), '[data-testid=project-notes]'), '.nm .chip')).toEqual(['nothing to trust', 'not git']);
    });

    it('opens a project’s page from its row, and from the chevron by keyboard', () => {
      const f = render();
      click(el(f), '[data-testid=project-pi-kit]');
      expect(store.openProject).toHaveBeenCalledWith(KIT);
      store.openProject.mockClear();
      click(el(f), '[data-testid=open-project-notes]');
      expect(store.openProject).toHaveBeenCalledWith(NOTES);
    });

    it('shows the page instead of the list while one is open', () => {
      const f = render();
      project.set(KIT);
      f.detectChanges();
      expect(el(f).querySelector('[data-testid=projects-list]')).toBeNull();
      expect(el(f).querySelector('pk-project-page')).not.toBeNull();
      // a search shows the matching settings (the list) over the page
      searching.set(true);
      f.detectChanges();
      expect(el(f).querySelector('pk-project-page')).toBeNull();
    });

    it('moves a project when a row is dropped on another, and one place with Alt+arrow', () => {
      const f = render();
      const row = (name: string) => q(el(f), `[data-testid=project-${name}]`);
      row('notes').dispatchEvent(new Event('dragstart', { bubbles: true }));
      const over = new Event('dragover', { bubbles: true, cancelable: true });
      row('pi-kit').dispatchEvent(over);
      expect(over.defaultPrevented).toBe(true);
      row('pi-kit').dispatchEvent(new Event('drop', { bubbles: true, cancelable: true }));
      expect(threads.moveProject).toHaveBeenCalledWith(NOTES, KIT);
      threads.moveProject.mockClear();
      const alt = new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, bubbles: true, cancelable: true });
      q(el(f), '[data-testid=open-project-form-api-spec]').dispatchEvent(alt);
      expect(threads.moveProject).toHaveBeenCalledWith(SPEC, KIT);
      // the first project cannot go up
      threads.moveProject.mockClear();
      q(el(f), '[data-testid=open-project-pi-kit]').dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, bubbles: true }),
      );
      expect(threads.moveProject).not.toHaveBeenCalled();
    });

    it('adds a folder: the picker of the desktop app when there is one, else the path is typed', async () => {
      const f = render();
      click(el(f), '[data-testid=add-project]');
      f.detectChanges();
      const input = q(el(f), '[data-testid=add-project-path]') as HTMLInputElement;
      expect(input).not.toBeNull();
      input.value = '/home/me/new';
      input.dispatchEvent(new Event('input'));
      f.detectChanges();
      click(el(f), '[data-testid=add-project-submit]');
      await vi.runAllTimersAsync();
      expect(threads.openWorkspace).toHaveBeenCalledWith('/home/me/new');
      f.detectChanges();
      expect(el(f).querySelector('[data-testid=add-project-form]')).toBeNull();

      (window as unknown as { piKit: unknown }).piKit = { showOpenDialog: vi.fn(async () => '/picked') };
      click(el(f), '[data-testid=add-project]');
      await vi.runAllTimersAsync();
      expect(threads.openWorkspace).toHaveBeenLastCalledWith('/picked');
      delete (window as unknown as { piKit?: unknown }).piKit;
    });

    it('has the defaults for every project in the control column, and saves a change', () => {
      const f = render();
      const group = q(el(f), '[data-testid=project-defaults]');
      expect(Array.from(group.querySelectorAll('.row > .ctl')).every((c) => c.classList.contains('ctl-w'))).toBe(true);
      const start = group.querySelector('[data-testid=default-start]') as HTMLSelectElement;
      expect(start.value).toBe('worktree');
      start.value = 'ask';
      start.dispatchEvent(new Event('change'));
      expect(page.saveDefaults).toHaveBeenCalledWith({ start: 'ask' });
      const root = group.querySelector('[data-testid=default-worktree-root]') as HTMLInputElement;
      root.value = '/srv/wt';
      root.dispatchEvent(new Event('change'));
      expect(page.saveDefaults).toHaveBeenCalledWith({ root: '/srv/wt' });
      const trustSelect = group.querySelector('[data-testid=default-trust]') as HTMLSelectElement;
      trustSelect.value = 'never';
      trustSelect.dispatchEvent(new Event('change'));
      expect(store.patch).toHaveBeenCalledWith({ defaultProjectTrust: 'never' });
    });

    it('tells a search that found only a project’s own settings to open a project', () => {
      store.matches.set(new Set(['project-carry']));
      searching.set(true);
      const f = render();
      expect(el(f).querySelector('[data-testid=projects-list] header p')?.textContent).toContain('on a project’s page');
      expect(el(f).querySelector('[data-testid=project-defaults]')).toBeNull();
    });
  });

  describe('a project’s page', () => {
    const render = () => {
      project.set(KIT);
      const f = TestBed.createComponent(ProjectPage);
      f.detectChanges();
      return f;
    };

    it('has one back link, the project’s name, path, branch and trust, and the three tabs with General open', () => {
      const f = render();
      expect(texts(el(f), '[data-testid=project-back]')).toEqual(['Projects']);
      expect(el(f).querySelector('.pk-project-heading h3')?.textContent).toBe('pi-kit');
      expect(el(f).querySelector('.pk-project-heading .path')?.textContent).toBe('~/pi-kit');
      expect(el(f).querySelector('[data-testid=project-branch-chip]')?.textContent?.trim()).toBe('main');
      expect(el(f).querySelector('[data-testid=project-trust-chip]')?.textContent).toBe('trusted');
      expect(tabs(el(f))).toEqual(['General', 'Worktrees', 'Sessions']);
      expect(q(el(f), '[role=tab][aria-selected=true]').textContent?.trim()).toBe('General');
      expect(q(el(f), '[data-testid=project-general]').closest('[role=tabpanel]')?.hasAttribute('hidden')).toBe(false);
      expect(q(el(f), '[data-testid=project-worktrees]').closest('[role=tabpanel]')?.hasAttribute('hidden')).toBe(true);
      // nothing of the page has a width of its own: every row's control is in the control column
      const rowsWithControls = Array.from(el(f).querySelectorAll('[data-testid=project-general] .row')).filter(
        (row) => row.querySelector(':scope > .ctl') !== null,
      );
      expect(rowsWithControls.length).toBeGreaterThan(3);
      for (const row of rowsWithControls)
        expect(row.querySelector(':scope > .ctl.ctl-w'), row.textContent ?? '').not.toBeNull();
      expect(el(f).querySelector('[data-testid=project-environment]')).toBeNull();
    });

    it('keeps the environment the settings belong to as a quiet line when there are peers', () => {
      environments.hasPeers.set(true);
      environments.ownerName.set('MBP M5 Max');
      const f = render();
      expect(el(f).querySelector('[data-testid=project-environment]')?.textContent?.trim()).toBe('MBP M5 Max');
    });

    it('starts on Sessions for the Review imports shortcut', () => {
      store.initialProjectTab.set('sessions');
      const f = render();
      expect(q(el(f), '[role=tab][aria-selected=true]').textContent?.trim()).toBe('Sessions');
      expect(threads.findExternalSessions).toHaveBeenCalledWith(KIT);
    });

    it('switches tabs by click and arrow keys, and starts a new project on General', () => {
      const f = render();
      selectTab(f, 'Worktrees');
      expect(q(el(f), '[data-testid=project-worktrees]').closest('[role=tabpanel]')?.hasAttribute('hidden')).toBe(
        false,
      );
      key(q(el(f), '[role=tab][aria-selected=true]'), 'ArrowRight');
      f.detectChanges();
      expect(q(el(f), '[role=tab][aria-selected=true]').textContent?.trim()).toBe('Sessions');
      project.set(SPEC);
      page.workspace.set(workspace(SPEC));
      f.detectChanges();
      expect(q(el(f), '[role=tab][aria-selected=true]').textContent?.trim()).toBe('General');
    });

    it('a folder that is not a repository has General and Sessions only, and says why', () => {
      page.workspace.set(workspace(NOTES, { branch: null, worktree: settings({ git: false }) }));
      page.worktree.set(settings({ git: false }));
      const f = render();
      expect(tabs(el(f))).toEqual(['General', 'Sessions']);
      expect(el(f).querySelector('[data-testid=project-not-git]')?.textContent).toContain('not a git repository');
      expect(el(f).querySelector('[data-testid=project-start]')).toBeNull();
      expect(el(f).querySelector('[data-testid=project-branch-chip]')).toBeNull();
      expect(el(f).querySelector('[data-testid=project-shown]')).not.toBeNull();
      expect(el(f).querySelector('[data-testid=forget-project]')).not.toBeNull();
    });

    describe('General', () => {
      it('the sidebar switch, Start and local switching save their own field', () => {
        const f = render();
        const shown = q(el(f), '[data-testid=project-shown]') as HTMLInputElement;
        shown.checked = false;
        shown.dispatchEvent(new Event('change'));
        expect(page.setShown).toHaveBeenCalledWith(false);

        expect(q(el(f), '[data-testid=project-start-worktree]').getAttribute('aria-checked')).toBe('true');
        click(el(f), '[data-testid=project-start-ask]');
        expect(page.save).toHaveBeenLastCalledWith({ start: 'ask' });

        const toggle = q(el(f), '[data-testid=project-switch]') as HTMLInputElement;
        toggle.checked = false;
        toggle.dispatchEvent(new Event('change'));
        expect(page.save).toHaveBeenLastCalledWith({ allowBranchSwitch: false });

        const agents = q(el(f), '[data-testid=project-agents]') as HTMLInputElement;
        agents.checked = true;
        agents.dispatchEvent(new Event('change'));
        expect(page.setAgents).toHaveBeenCalledWith(true);
      });

      it('reviews resources before enabling them, disables directly, and handles a folder with no resources', () => {
        const f = render();
        expect(el(f).querySelector('[data-testid=project-trust-hint]')?.textContent).toBe(
          '1 skill, 1 extension enabled',
        );
        const toggle = q(el(f), '[data-testid=project-trusted]') as HTMLInputElement;
        expect(toggle.checked).toBe(true);
        toggle.checked = false;
        toggle.dispatchEvent(new Event('change'));
        expect(page.setTrusted).toHaveBeenCalledWith(false);
        toggle.checked = true;
        toggle.dispatchEvent(new Event('change'));
        expect(toggle.checked).toBe(false);
        expect(page.setTrusted).not.toHaveBeenCalledWith(true);
        expect(store.reviewFolder).toHaveBeenCalledWith(KIT);
        click(el(f), '[data-testid=project-review]');
        expect(store.reviewFolder).toHaveBeenCalledTimes(2);

        trustState.set(trust(KIT, { status: 'ask', source: 'none' }));
        f.detectChanges();
        expect(el(f).querySelector('[data-testid=project-trust-hint]')?.textContent).toBe(
          '1 skill, 1 extension waiting for an answer',
        );
        trustState.set(trust(KIT, { status: 'untrusted', source: 'extension' }));
        f.detectChanges();
        expect(el(f).querySelector('[data-testid=project-trust-hint]')?.textContent).toBe(
          '1 skill, 1 extension not loaded · decided by an extension',
        );
        trustState.set(trust(KIT, { hasResources: false, resources: [] }));
        f.detectChanges();
        expect(el(f).querySelector('[data-testid=project-review]')).toBeNull();
        expect((q(el(f), '[data-testid=project-trusted]') as HTMLInputElement).disabled).toBe(true);
      });

      it('Forget asks in a dialog that Escape closes on its own and gives the focus back', () => {
        const f = render();
        const forget = q(el(f), '[data-testid=forget-project]');
        forget.focus();
        forget.click();
        f.detectChanges();
        expect(page.askForget).toHaveBeenCalled();
        const dialog = q(el(f), '[data-testid=forget-dialog]');
        expect(dialog.querySelector('h2')?.textContent).toBe('Forget pi-kit?');
        const outside = vi.fn();
        el(f).addEventListener('keydown', outside);
        const escape = key(q(dialog, '[role=dialog]'), 'Escape');
        expect(escape.defaultPrevented).toBe(true);
        expect(outside).not.toHaveBeenCalled();
        expect(page.cancelConfirm).toHaveBeenCalled();
        expect(store.closeProject).not.toHaveBeenCalled();
        f.detectChanges();
        expect(el(f).querySelector('[data-testid=forget-dialog]')).toBeNull();
        expect(document.activeElement).toBe(forget);

        forget.click();
        f.detectChanges();
        click(el(f), '[data-testid=forget-dialog] .pk-backdrop');
        expect(page.cancelConfirm).toHaveBeenCalledTimes(2);
        forget.click();
        f.detectChanges();
        click(el(f), '[data-testid=forget-confirm]');
        expect(page.forget).toHaveBeenCalled();
      });
    });

    describe('Worktrees', () => {
      const open = () => {
        const f = render();
        selectTab(f, 'Worktrees');
        return f;
      };

      it('sums up the defaults of new worktrees in two cells', () => {
        const f = open();
        expect(el(f).querySelector('[data-testid=summary-branch]')?.textContent?.replace(/\s+/g, ' ').trim()).toBe(
          'Branch from main',
        );
        expect(el(f).querySelector('[data-testid=summary-branch-rule]')?.textContent?.replace(/\s+/g, ' ').trim()).toBe(
          'Prefix pi-kit/ · Ask before copying changes',
        );
        expect(el(f).querySelector('[data-testid=summary-folder]')?.textContent?.trim()).toBe('~/.pi-kit/worktrees');
        expect(el(f).querySelector('[data-testid=summary-remove]')?.textContent?.trim()).toBe('Ask before removing');
        page.worktree.set(
          settings({ base: 'develop', branchMode: 'detached', root: '/srv/wt', removeFolder: 'after-7-days' }),
        );
        f.detectChanges();
        expect(el(f).querySelector('[data-testid=summary-branch]')?.textContent?.replace(/\s+/g, ' ').trim()).toBe(
          'Branch from develop',
        );
        expect(el(f).querySelector('[data-testid=summary-branch-rule]')?.textContent?.replace(/\s+/g, ' ').trim()).toBe(
          'Detached, branch later · Ask before copying changes',
        );
        expect(el(f).querySelector('[data-testid=summary-folder]')?.textContent?.trim()).toBe('/srv/wt');
        expect(el(f).querySelector('[data-testid=summary-remove]')?.textContent?.trim()).toBe('Remove after 7 days');
      });

      it('Edit defaults: a local draft of every default, saved as one patch of what differs', async () => {
        const f = open();
        click(el(f), '[data-testid=edit-defaults]');
        f.detectChanges();
        const dialog = q(el(f), '[data-testid=worktree-defaults-dialog]');
        expect(dialog.querySelector('h2')?.textContent).toBe('Worktree defaults');
        expect(dialog.querySelector('.hint')?.textContent).toBe('Applies only to new worktrees in pi-kit.');
        const root = q(dialog, '[data-testid=project-root]') as HTMLInputElement;
        expect(root.placeholder).toBe('~/.pi-kit/worktrees');
        expect(root.value).toBe('');
        const base = q(dialog, '[data-testid=project-base]') as HTMLSelectElement;
        expect(Array.from(base.options).map((o) => o.textContent?.trim())).toEqual([
          'the checked-out branch',
          'main',
          'develop',
          'origin/main (fetch first)',
        ]);
        expect((q(dialog, '[data-testid=project-prefix]') as HTMLInputElement).value).toBe('pi-kit/');

        const prefix = q(dialog, '[data-testid=project-prefix]') as HTMLInputElement;
        prefix.value = 'feat/';
        prefix.dispatchEvent(new Event('input'));
        const carry = q(dialog, '[data-testid=project-carry]') as HTMLSelectElement;
        carry.value = 'always';
        carry.dispatchEvent(new Event('change'));
        base.value = 'develop';
        base.dispatchEvent(new Event('change'));
        base.value = '';
        base.dispatchEvent(new Event('change'));
        f.detectChanges();
        expect(page.save).not.toHaveBeenCalled();
        click(el(f), '[data-testid=defaults-save]');
        await vi.runAllTimersAsync();
        f.detectChanges();
        expect(page.save).toHaveBeenCalledTimes(1);
        expect(page.save).toHaveBeenCalledWith({ branchPrefix: 'feat/', carryChanges: 'always' });
        expect(el(f).querySelector('[data-testid=worktree-defaults-dialog]')).toBeNull();
      });

      it('only saves the edited fields when a workspace refresh arrives during editing', async () => {
        const f = open();
        click(el(f), '[data-testid=edit-defaults]');
        f.detectChanges();
        const prefix = q(el(f), '[data-testid=project-prefix]') as HTMLInputElement;
        prefix.value = 'feature/';
        prefix.dispatchEvent(new Event('input'));
        page.worktree.set(settings({ root: '/new/location', removeFolder: 'never' }));
        f.detectChanges();
        click(el(f), '[data-testid=defaults-save]');
        await vi.runAllTimersAsync();
        expect(page.save).toHaveBeenCalledWith({ branchPrefix: 'feature/' });
      });

      it('Edit defaults: nothing changed closes without a request, Cancel drops the draft, detached has no prefix', async () => {
        const f = open();
        click(el(f), '[data-testid=edit-defaults]');
        f.detectChanges();
        click(el(f), '[data-testid=defaults-save]');
        await vi.runAllTimersAsync();
        f.detectChanges();
        expect(page.save).not.toHaveBeenCalled();
        expect(el(f).querySelector('[data-testid=worktree-defaults-dialog]')).toBeNull();

        click(el(f), '[data-testid=edit-defaults]');
        f.detectChanges();
        const branch = q(el(f), '[data-testid=project-branch]') as HTMLSelectElement;
        branch.value = 'detached';
        branch.dispatchEvent(new Event('change'));
        f.detectChanges();
        expect(el(f).querySelector('[data-testid=project-prefix]')).toBeNull();
        click(el(f), '[data-testid=defaults-cancel]');
        f.detectChanges();
        expect(page.save).not.toHaveBeenCalled();
        expect(el(f).querySelector('[data-testid=worktree-defaults-dialog]')).toBeNull();
        click(el(f), '[data-testid=edit-defaults]');
        f.detectChanges();
        expect((q(el(f), '[data-testid=project-branch]') as HTMLSelectElement).value).toBe('named');
      });

      it('Edit defaults: a failed save keeps the dialog open with the draft and says so', async () => {
        page.save.mockResolvedValueOnce(false);
        const f = open();
        click(el(f), '[data-testid=edit-defaults]');
        f.detectChanges();
        const remove = q(el(f), '[data-testid=project-remove]') as HTMLSelectElement;
        remove.value = 'never';
        remove.dispatchEvent(new Event('change'));
        f.detectChanges();
        click(el(f), '[data-testid=defaults-save]');
        await vi.runAllTimersAsync();
        f.detectChanges();
        expect(page.save).toHaveBeenCalledWith({ removeFolder: 'never' });
        expect(el(f).querySelector('[data-testid=defaults-error]')?.textContent).toContain('were not saved');
        expect((q(el(f), '[data-testid=project-remove]') as HTMLSelectElement).value).toBe('never');
      });

      describe('the setup scripts', () => {
        it('lists them with the first as the default, the suggested one marked, and an action per row', () => {
          page.worktree.set(settings({ setupSuggested: true }));
          const f = open();
          const items = Array.from(el(f).querySelectorAll('[data-testid=project-scripts] .pk-item'));
          expect(items.map((i) => i.querySelector('.nm')?.textContent?.replace(/\s+/g, ' ').trim())).toEqual([
            'Node DefaultSuggested',
            'Full',
          ]);
          expect(items[0]?.querySelector('.ds')?.textContent?.replace(/\s+/g, ' ').trim()).toBe(
            'npm ci· copies .env.local',
          );
          expect(items[0]?.querySelector('[data-testid=script-default-node]')).toBeNull();
          click(el(f), '[data-testid=script-default-full]');
          expect(page.makeDefaultScript).toHaveBeenCalledWith('full');
        });

        it('submits the script draft through its form and closes on Cancel or Escape', async () => {
          const f = open();
          click(el(f), '[data-testid=script-edit-full]');
          f.detectChanges();
          expect(page.editScript).toHaveBeenCalledWith('full');
          const dialog = q(el(f), '[data-testid=script-dialog]');
          expect(dialog.querySelector('h2')?.textContent).toBe('Edit setup script');
          expect((q(dialog, '[data-testid=script-name]') as HTMLInputElement).value).toBe('Full');
          expect(q(dialog, '[data-testid=script-save]').textContent?.trim()).toBe('Save changes');
          key(q(dialog, '[role=dialog]'), 'Escape');
          expect(page.cancelScript).toHaveBeenCalled();
          f.detectChanges();
          expect(el(f).querySelector('[data-testid=script-dialog]')).toBeNull();

          click(el(f), '[data-testid=add-script]');
          f.detectChanges();
          expect(q(el(f), '[data-testid=script-dialog] h2').textContent).toBe('Add setup script');
          expect(q(el(f), '[data-testid=script-save]').textContent?.trim()).toBe('Add script…');
          const name = q(el(f), '[data-testid=script-name]') as HTMLInputElement;
          name.value = 'Docs';
          name.dispatchEvent(new Event('input'));
          expect(page.setDraft).toHaveBeenLastCalledWith({ name: 'Docs' });
          const copy = q(el(f), '[data-testid=script-copy]') as HTMLTextAreaElement;
          copy.value = '.env\nconfig.json';
          copy.dispatchEvent(new Event('input'));
          expect(page.setDraft).toHaveBeenLastCalledWith({ copy: '.env\nconfig.json' });
          const submit = q(el(f), '[data-testid=script-save]') as HTMLButtonElement;
          expect(submit.form).toBe(q(el(f), '[data-testid=script-form]'));
          expect(submit.type).toBe('submit');
          click(el(f), '[data-testid=script-save]');
          await vi.runAllTimersAsync();
          expect(page.saveScript).toHaveBeenCalledTimes(1);
          click(el(f), '[data-testid=script-cancel]');
          expect(page.cancelScript).toHaveBeenCalledTimes(2);
        });

        it('says what is wrong with a draft, and invites the first script when there is none', () => {
          page.scripts.set([]);
          const f = open();
          expect(el(f).querySelector('[data-testid=scripts-empty]')).not.toBeNull();
          page.editError.set('Give the script a name.');
          editing.set({ id: null, name: '', command: '', copy: '' });
          f.detectChanges();
          expect(el(f).querySelector('[data-testid=script-error]')?.textContent).toBe('Give the script a name.');
          page.editError.set(undefined);
        });

        it('Remove asks in a dialog before the script goes', () => {
          const f = open();
          click(el(f), '[data-testid=script-remove-node]');
          f.detectChanges();
          expect(page.askRemoveScript).toHaveBeenCalledWith('node');
          const dialog = q(el(f), '[data-testid=script-remove-dialog]');
          expect(dialog.querySelector('h2')?.textContent).toBe('Remove Node?');
          click(dialog, '[data-testid=script-remove-cancel]');
          expect(page.cancelConfirm).toHaveBeenCalled();
          expect(page.removeScript).not.toHaveBeenCalled();
          f.detectChanges();
          click(el(f), '[data-testid=script-remove-node]');
          f.detectChanges();
          click(el(f), '[data-testid=script-remove-confirm]');
          expect(page.removeScript).toHaveBeenCalledWith('node');
        });
      });

      describe('the open worktrees', () => {
        const row = (over: Partial<OpenWorktreeRow> = {}): OpenWorktreeRow => ({
          threadId: 't1',
          branch: 'pi-kit/settings-ux',
          detached: false,
          title: 'Settings v2 proposal',
          state: { text: 'idle', tone: 'off' },
          ahead: 14,
          base: 'main',
          path: '/home/me/.pi-kit/worktrees/pi-kit/settings-ux',
          archived: false,
          busy: false,
          merged: false,
          ...over,
        });

        it('has a row per worktree with the branch, title, commits ahead, state and a Manage button', () => {
          rows.set([
            row(),
            row({
              threadId: 't2',
              branch: 'detached',
              detached: true,
              title: 'Loose idea',
              ahead: null,
              state: { text: 'running', tone: 'ok' },
              busy: true,
            }),
          ]);
          const f = open();
          const items = Array.from(el(f).querySelectorAll('[data-testid=project-open-worktrees] .pk-item'));
          expect(items).toHaveLength(2);
          expect(el(f).querySelector('[data-testid=worktree-count]')?.textContent).toBe('2');
          expect(items[0]?.querySelector('[data-testid=worktree-branch]')?.textContent).toBe('pi-kit/settings-ux');
          expect(items[0]?.querySelector('[data-testid=worktree-state]')?.textContent).toBe('idle');
          expect(items[0]?.querySelector('[data-testid=worktree-thread]')?.textContent).toBe('Settings v2 proposal');
          expect(items[0]?.querySelector('[data-testid=worktree-ahead]')?.textContent).toContain(
            '14 commits ahead of main',
          );
          expect(items[1]?.querySelector('[data-testid=worktree-ahead]')).toBeNull();
          expect(items[1]?.querySelector('[data-testid=manage-t2]')).not.toBeNull();
        });

        it('Manage opens the dialog: Hand off and Merge back open the thread’s dialogs, a running thread can do nothing', () => {
          rows.set([row(), row({ threadId: 't2', title: 'Loose idea', busy: true })]);
          const f = open();
          click(el(f), '[data-testid=manage-t1]');
          f.detectChanges();
          expect(page.manage).toHaveBeenCalledWith('t1');
          const dialog = q(el(f), '[data-testid=manage-dialog]');
          expect(dialog.querySelector('.hint')?.textContent).toBe('Settings v2 proposal · 14 commits ahead of main');
          expect(dialog.querySelector('[data-testid=manage-branch]')?.textContent).toBe('pi-kit/settings-ux');
          expect(texts(dialog, '[data-testid=manage-actions] > button > .lines > :first-child')).toEqual([
            'Hand off to local',
            'Merge back…',
            'Remove worktree',
          ]);
          click(dialog, '[data-testid=handoff-t1]');
          expect(page.handoff).toHaveBeenCalledWith('t1');
          f.detectChanges();
          expect(el(f).querySelector('[data-testid=manage-dialog]')).toBeNull();

          click(el(f), '[data-testid=manage-t1]');
          f.detectChanges();
          click(el(f), '[data-testid=merge-t1]');
          expect(page.mergeBack).toHaveBeenCalledWith('t1');
          f.detectChanges();

          click(el(f), '[data-testid=manage-t2]');
          f.detectChanges();
          expect(el(f).querySelector('[data-testid=manage-busy]')?.textContent).toContain('A run is going');
          for (const id of ['handoff-t2', 'merge-t2', 'remove-folder-t2'])
            expect((q(el(f), `[data-testid=${id}]`) as HTMLButtonElement).disabled).toBe(true);
          click(el(f), '[data-testid=manage-done]');
          expect(page.closeManage).toHaveBeenCalled();
        });

        it('Remove worktree asks inside the dialog, and offers to remove anyway when git refused', async () => {
          rows.set([row()]);
          const f = open();
          click(el(f), '[data-testid=manage-t1]');
          f.detectChanges();
          click(el(f), '[data-testid=remove-folder-t1]');
          expect(page.askRemove).toHaveBeenCalledWith('t1');
          f.detectChanges();
          const confirm = q(el(f), '[data-testid=remove-confirm]');
          expect(confirm.textContent).toContain('The thread carries on in the project folder');
          expect(q(confirm, '[data-testid=remove-confirm-yes]').textContent?.trim()).toBe('Remove worktree');
          expect(el(f).querySelector('[data-testid=manage-actions]')).toBeNull();
          click(confirm, '[data-testid=remove-cancel]');
          expect(page.cancelConfirm).toHaveBeenCalled();
          f.detectChanges();
          expect(el(f).querySelector('[data-testid=manage-actions]')).not.toBeNull();

          click(el(f), '[data-testid=remove-folder-t1]');
          f.detectChanges();
          click(el(f), '[data-testid=remove-confirm-yes]');
          await vi.runAllTimersAsync();
          expect(page.removeFolder).toHaveBeenCalled();
          confirming.set({
            kind: 'remove',
            threadId: 't1',
            force: true,
            message: 'The worktree has 2 uncommitted changes.',
          });
          f.detectChanges();
          expect(el(f).querySelector('[data-testid=remove-confirm]')?.textContent).toContain('2 uncommitted changes');
          expect(el(f).querySelector('[data-testid=remove-confirm-yes]')?.textContent?.trim()).toBe('Remove anyway');
        });

        it('says there is none when the project has no worktree, and the dialog goes with its row', () => {
          const f = open();
          expect(el(f).querySelector('[data-testid=worktrees-empty]')?.textContent).toContain('No open worktrees');
          rows.set([row()]);
          f.detectChanges();
          click(el(f), '[data-testid=manage-t1]');
          f.detectChanges();
          expect(el(f).querySelector('[data-testid=manage-dialog]')).not.toBeNull();
          rows.set([]);
          f.detectChanges();
          expect(el(f).querySelector('[data-testid=manage-dialog]')).toBeNull();
        });
      });
    });

    describe('Sessions', () => {
      /** The tab's first visit reads the local sessions once; the page itself scans nothing. */
      const open = () => {
        const f = render();
        selectTab(f, 'Sessions');
        return f;
      };
      const openDialog = async (f: ReturnType<typeof open>) => {
        click(el(f), '[data-testid=import-sessions]');
        f.detectChanges();
        await vi.waitFor(() => {
          f.detectChanges();
          expect(el(f).querySelector('[data-testid=import-list]')).not.toBeNull();
        });
      };
      const pick = (f: ReturnType<typeof open>, key: string) => {
        const box = q(el(f), `[data-testid=import-session-${key}] input`) as HTMLInputElement;
        box.checked = true;
        box.dispatchEvent(new Event('change'));
        f.detectChanges();
      };

      it('scans nothing when the page opens, reads once on the first visit, and the dialog lists what it found', async () => {
        threads.findExternalSessions.mockResolvedValueOnce({
          sessions: [
            session(),
            session({ key: 'c'.repeat(64), title: 'Pricing page copy', status: 'changed', importedThreadId: 'old' }),
            session({ key: 'd'.repeat(64), title: 'Done before', status: 'imported', importedThreadId: 'done' }),
          ],
          unavailable: ['codex'],
          skipped: 2,
        });
        const f = render();
        expect(threads.findExternalSessions).not.toHaveBeenCalled();
        expect(el(f).querySelector('[data-testid=imports-summary]')?.textContent).toContain('Not checked yet');
        expect(el(f).querySelector('[data-testid=imports-empty]')?.textContent).toContain('Not checked yet');
        selectTab(f, 'Sessions');
        await vi.waitFor(() => {
          f.detectChanges();
          expect(el(f).querySelector('[data-testid=imports-summary]')?.textContent).toBe('1 new · 1 updated');
        });
        expect(threads.findExternalSessions).toHaveBeenCalledTimes(1);
        expect(threads.findExternalSessions).toHaveBeenCalledWith(KIT);
        await openDialog(f);
        expect(threads.findExternalSessions).toHaveBeenCalledTimes(1);
        expect(texts(el(f), '[data-testid=import-list] .nm')).toEqual([
          'Existing conversation',
          'Pricing page copy Updated',
        ]);
        expect(el(f).querySelector('[data-testid=import-dialog]')?.textContent).toContain(
          'Unavailable on this machine: Codex.',
        );
        expect(el(f).querySelector('[data-testid=import-dialog]')?.textContent).toContain('Skipped 2');
        // nothing is selected until the person picks; Select all takes the new and the changed one
        expect((q(el(f), '[data-testid=import-selected]') as HTMLButtonElement).disabled).toBe(true);
        click(el(f), '[data-testid=select-all]');
        f.detectChanges();
        expect(q(el(f), '[data-testid=import-selected]').textContent?.trim()).toBe('Import 2');
        expect((q(el(f), '[data-testid=import-selected]') as HTMLButtonElement).disabled).toBe(false);
        // the copies are listed on the tab with Open copy
        expect(texts(el(f), '[data-testid=imported-copies] .pk-item .nm')).toEqual([
          'Pricing page copy Updated',
          'Done before',
        ]);
        click(el(f), `[data-testid=open-import-${'d'.repeat(64)}]`);
        expect(threads.select).toHaveBeenCalledWith('done');
        click(el(f), '[data-testid=check-imports]');
        expect(threads.findExternalSessions).toHaveBeenCalledTimes(2);
      });

      it('imports a native copy before compaction and retries only compaction when the model fails', async () => {
        threads.findExternalSessions.mockResolvedValueOnce({ sessions: [session()], unavailable: [], skipped: 0 });
        compactSession.mockRejectedValueOnce(new Error('Model unavailable'));
        const f = open();
        await openDialog(f);
        pick(f, session().key);
        const compact = q(el(f), '[data-testid=compact-imports]') as HTMLInputElement;
        expect(compact.checked).toBe(false);
        compact.checked = true;
        compact.dispatchEvent(new Event('change'));
        click(el(f), '[data-testid=import-selected]');
        await vi.waitFor(() => {
          f.detectChanges();
          expect(el(f).textContent).toContain('Imported successfully. Compaction failed: Model unavailable');
        });
        expect(threads.importExternalSession).toHaveBeenCalledWith(KIT, {
          key: session().key,
          fingerprint: session().fingerprint,
        });
        expect(compactSession).toHaveBeenCalledWith('imported-copy');
        // the import went through: the dialog closed, the copy is on the tab with Retry compaction and Open copy
        expect(el(f).querySelector('[data-testid=import-dialog]')).toBeNull();
        const copy = q(el(f), `[data-testid=imported-${session().key}]`);
        expect(copy.querySelector(`[data-testid=open-import-${session().key}]`)).not.toBeNull();
        expect(el(f).querySelector('[data-testid=imports-summary]')?.textContent).toBe('Nothing new to import');
        click(copy, `[data-testid=retry-compact-${session().key}]`);
        await vi.waitFor(() => {
          f.detectChanges();
          expect(el(f).querySelector(`[data-testid=retry-compact-${session().key}]`)).toBeNull();
        });
        expect(threads.importExternalSession).toHaveBeenCalledTimes(1);
        expect(compactSession).toHaveBeenCalledTimes(2);
      });

      it('keeps the dialog open with the failure when an import itself fails', async () => {
        threads.findExternalSessions.mockResolvedValueOnce({ sessions: [session()], unavailable: [], skipped: 0 });
        threads.importExternalSession.mockRejectedValueOnce(new Error('Disk full'));
        const f = open();
        await openDialog(f);
        pick(f, session().key);
        click(el(f), '[data-testid=import-selected]');
        await vi.waitFor(() => {
          f.detectChanges();
          expect(el(f).querySelector('[data-testid=import-dialog]')?.textContent).toContain('Disk full');
        });
        expect((q(el(f), '[data-testid=import-selected]') as HTMLButtonElement).disabled).toBe(false);
        click(el(f), '[data-testid=import-cancel]');
        f.detectChanges();
        expect(el(f).querySelector('[data-testid=import-dialog]')).toBeNull();
      });

      it('ignores an old import when the user leaves a project and returns before it completes', async () => {
        threads.findExternalSessions.mockResolvedValue({ sessions: [session()], unavailable: [], skipped: 0 });
        let finish!: (value: { id: string }) => void;
        threads.importExternalSession.mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              finish = resolve;
            }),
        );
        const f = open();
        await openDialog(f);
        pick(f, session().key);
        click(el(f), '[data-testid=import-selected]');
        await vi.waitFor(() => expect(finish).toBeDefined());
        page.workspace.set(workspace(SPEC));
        f.detectChanges();
        expect(el(f).querySelector('[data-testid=import-dialog]')).toBeNull();
        await vi.waitFor(() => expect(threads.findExternalSessions).toHaveBeenCalledWith(SPEC));
        page.workspace.set(workspace(KIT));
        f.detectChanges();
        await openDialog(f);
        finish({ id: 'old-import' });
        await vi.advanceTimersByTimeAsync(0);
        f.detectChanges();
        expect(el(f).querySelector(`[data-testid=imported-${session().key}]`)).toBeNull();
        expect(el(f).querySelector(`[data-testid=import-session-${session().key}]`)).not.toBeNull();
        expect((q(el(f), '[data-testid=import-selected]') as HTMLButtonElement).disabled).toBe(true);
      });

      it('drops discovery results for a project the user has left', async () => {
        let finish!: (value: ExternalSessions) => void;
        threads.findExternalSessions.mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              finish = resolve;
            }),
        );
        const f = open();
        await vi.waitFor(() => expect(threads.findExternalSessions).toHaveBeenCalledWith(KIT));
        page.workspace.set(workspace(SPEC));
        f.detectChanges();
        await vi.waitFor(() => expect(threads.findExternalSessions).toHaveBeenLastCalledWith(SPEC));
        finish({ sessions: [session({ key: 'old', title: 'Wrong project' })], unavailable: [], skipped: 0 });
        await vi.advanceTimersByTimeAsync(0);
        f.detectChanges();
        expect(el(f).textContent).not.toContain('Wrong project');
        expect(el(f).querySelector('[data-testid=imports-summary]')?.textContent).toBe('Nothing new to import');
      });
    });

    it('Back slides the page out and closes it; with reduced motion at once', () => {
      const f = render();
      click(el(f), '[data-testid=project-back]');
      f.detectChanges();
      expect(el(f).querySelector('.pk-detail')?.classList.contains('leaving')).toBe(true);
      expect(store.closeProject).not.toHaveBeenCalled();
      vi.advanceTimersByTime(200);
      expect(store.closeProject).toHaveBeenCalledTimes(1);

      const reduced = vi.spyOn(window, 'matchMedia').mockReturnValue({ matches: true } as MediaQueryList);
      store.closeProject.mockClear();
      click(el(f), '[data-testid=project-back]');
      expect(store.closeProject).toHaveBeenCalledTimes(1);
      reduced.mockRestore();
    });
  });
});

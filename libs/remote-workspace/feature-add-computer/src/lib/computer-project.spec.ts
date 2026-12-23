import { TestBed } from '@angular/core/testing';
import type { RemoteWorkspaceSetup } from '@pi-kit/remote-protocol';
import { ComputerProject } from './computer-project';

describe('ComputerProject', () => {
  const host = '33333333-3333-4333-8333-333333333333';
  const fresh: RemoteWorkspaceSetup = {
    projects: [],
    cloneProjects: [],
    canConfigure: true,
    canAddProjects: true,
    canCreateEmptyProjects: true,
  };

  async function mount(workspace: RemoteWorkspaceSetup) {
    TestBed.resetTestingModule();
    Object.assign(HTMLDialogElement.prototype, {
      showModal(this: HTMLDialogElement): void {
        this.setAttribute('open', '');
      },
      close(this: HTMLDialogElement): void {
        this.removeAttribute('open');
      },
    });
    const fixture = TestBed.createComponent(ComputerProject);
    fixture.componentRef.setInput('host', host);
    fixture.componentRef.setInput('hostName', 'Build server');
    fixture.componentRef.setInput('workspace', workspace);
    await fixture.whenStable();
    const element: HTMLElement = fixture.nativeElement;
    const sources = () =>
      [...element.querySelectorAll<HTMLElement>('[data-testid^="project-source-"]')].map((item) =>
        item.dataset['testid']?.replace('project-source-', ''),
      );
    const choose = async (source: string) => {
      element.querySelector<HTMLButtonElement>(`[data-testid="project-source-${source}"]`)?.click();
      await fixture.whenStable();
      return element.querySelector<HTMLSelectElement>('select[name="source"]');
    };
    return { element, choose, sources, fixture };
  }

  it('offers only the approved folders in a dialog and closes it on selection', async () => {
    const { element, choose, fixture } = await mount({ ...fresh, projects: ['approved'] });
    const completed = vi.fn();
    fixture.componentInstance.completed.subscribe(completed);
    await choose('existing');
    const dialog = element.querySelector('dialog[open]');
    expect(dialog?.querySelector('input')).toBeNull();
    Array.from(dialog!.querySelectorAll('button'))
      .find((b) => b.textContent?.includes('approved'))
      ?.click();
    await fixture.whenStable();
    expect(completed).toHaveBeenCalledWith('approved');
    expect(element.querySelector('dialog')).toBeNull();
  });

  it('puts starting fresh before importing from GitHub and lists approved folders only when there are some', async () => {
    const { sources } = await mount(fresh);
    expect(sources()).toEqual(['empty', 'repository']);
    const approved = await mount({ ...fresh, projects: ['approved'] });
    expect(approved.sources()).toEqual(['empty', 'repository', 'existing']);
  });

  it('does not offer approved folders when the computer has none, even if it accepts new projects', async () => {
    const { sources } = await mount({ ...fresh, canCreateEmptyProjects: undefined });
    expect(sources()).toEqual(['repository']);
  });

  it('shows approved projects above the available project actions', async () => {
    const { element } = await mount({ ...fresh, projects: ['approved'] });
    const lead = element.querySelector('[data-testid="project-source-empty"]')!;
    expect(lead.classList.contains('pk-wizard-choice')).toBe(true);
    expect(lead.closest('[role="group"]')).not.toBeNull();
    const ways = element.querySelector('.pk-wizard-ways')!;
    expect([...ways.children].map((way) => way.getAttribute('data-testid'))).toEqual([
      'project-source-repository',
      'project-source-existing',
    ]);
    expect([...ways.children].every((way) => way.classList.contains('pk-wizard-way'))).toBe(true);
    const ready = element.querySelector('[data-testid="ready-projects"]')!;
    expect(ready.textContent).toContain('approved');
    expect(ready.querySelector('.pk-wizard-summary > .tile')?.classList.contains('ok')).toBe(true);
  });

  it('leaves the list out when only one way remains', async () => {
    const { element } = await mount({ ...fresh, canCreateEmptyProjects: undefined });
    expect(
      element.querySelector('[data-testid="project-source-repository"]')?.classList.contains('pk-wizard-choice'),
    ).toBe(true);
    expect(element.querySelector('.pk-wizard-ways')).toBeNull();
  });

  it('starts the project form with the repository when the person chose to import one', async () => {
    const { choose } = await mount(fresh);
    expect((await choose('repository'))?.value).toBe('repository');
  });

  it('starts the project form empty when the person chose to start fresh', async () => {
    const { choose } = await mount(fresh);
    expect((await choose('empty'))?.value).toBe('empty');
  });
});

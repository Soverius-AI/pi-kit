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
    const choose = async (name: RegExp) => {
      [...element.querySelectorAll<HTMLButtonElement>('button')]
        .find((item) => name.test(item.textContent ?? ''))
        ?.click();
      await fixture.whenStable();
      return element.querySelector<HTMLSelectElement>('select[name="source"]');
    };
    return { element, choose, fixture };
  }

  it('offers only the approved folders in a dialog and closes it on selection', async () => {
    const { element, choose, fixture } = await mount({ ...fresh, projects: ['approved'] });
    const completed = vi.fn();
    fixture.componentInstance.completed.subscribe(completed);
    await choose(/Use an existing folder/);
    const dialog = element.querySelector('dialog[open]');
    expect(dialog?.querySelector('input')).toBeNull();
    Array.from(dialog!.querySelectorAll('button'))
      .find((b) => b.textContent?.includes('approved'))
      ?.click();
    await fixture.whenStable();
    expect(completed).toHaveBeenCalledWith('approved');
    expect(element.querySelector('dialog')).toBeNull();
  });

  it('starts the project form with the repository when the person chose to clone one', async () => {
    const { choose } = await mount(fresh);
    expect((await choose(/^\s*Clone a repository/))?.value).toBe('repository');
  });

  it('starts the project form empty when the person chose an empty project', async () => {
    const { choose } = await mount(fresh);
    expect((await choose(/^\s*Start an empty project/))?.value).toBe('empty');
  });
});

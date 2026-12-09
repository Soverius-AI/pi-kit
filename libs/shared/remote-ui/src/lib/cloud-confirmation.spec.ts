import { Component, signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { CloudConfirmation } from './cloud-confirmation';
import { CloudNotices } from './cloud-notices';

@Component({
  imports: [CloudConfirmation],
  template: `
    <button type="button" id="opener" (click)="open.set(true)">Remove Build server</button>
    @if (open()) {
      <pk-cloud-confirmation
        heading="Remove computer"
        description="“Build server” is disconnected and leaves this team’s Fleet."
        action="Remove computer"
        busyAction="Removing…"
        cancelLabel="Cancel"
        [destructive]="destructive()"
        [busy]="busy()"
        [problem]="problem()"
        (dismissed)="dismissed.set(dismissed() + 1); open.set(false)"
        (confirmed)="confirmed.set(confirmed() + 1)"
      />
    }
  `,
})
class Host {
  readonly open = signal(false);
  readonly destructive = signal(true);
  readonly busy = signal(false);
  readonly problem = signal('');
  readonly dismissed = signal(0);
  readonly confirmed = signal(0);
}

describe('CloudConfirmation', () => {
  let fixture: ComponentFixture<Host>;
  let host: Host;
  let element: HTMLElement;

  const dialog = (): HTMLDialogElement | null => element.querySelector('dialog');
  const button = (name: string): HTMLButtonElement | undefined =>
    [...element.querySelectorAll<HTMLButtonElement>('dialog button')].find(
      (candidate) => candidate.textContent?.trim() === name,
    );
  const show = async (): Promise<void> => {
    const opener = element.querySelector<HTMLButtonElement>('#opener');
    opener?.focus();
    opener?.click();
    await fixture.whenStable();
  };
  const pressEscape = (): void => {
    dialog()?.dispatchEvent(new Event('cancel', { cancelable: true }));
  };
  const clickBackdrop = (): void => {
    dialog()?.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    dialog()?.dispatchEvent(new Event('click', { bubbles: true }));
  };

  beforeEach(async () => {
    Object.assign(HTMLDialogElement.prototype, {
      showModal(this: HTMLDialogElement): void {
        this.setAttribute('open', '');
      },
      close(this: HTMLDialogElement): void {
        this.removeAttribute('open');
      },
    });
    fixture = TestBed.createComponent(Host);
    host = fixture.componentInstance;
    element = fixture.nativeElement;
    document.body.append(element);
    await fixture.whenStable();
  });

  afterEach(() => element.remove());

  it('names the action, describes it, and puts Cancel before the filled action', async () => {
    await show();

    expect(dialog()?.hasAttribute('open')).toBe(true);
    expect(dialog()?.querySelector('h2')?.textContent?.trim()).toBe('Remove computer');
    const described = dialog()?.getAttribute('aria-describedby') ?? '';
    expect(element.querySelector(`[id="${described}"]`)?.textContent).toContain('Build server');
    expect(dialog()?.querySelector('.pk-close')).toBeNull();
    const [cancel, action] = [...element.querySelectorAll<HTMLButtonElement>('.dialog-actions button')];
    expect(cancel.textContent?.trim()).toBe('Cancel');
    expect(cancel.className).toBe('btn btn-sm btn-ghost');
    expect(action.textContent?.trim()).toBe('Remove computer');
    expect(action.classList.contains('btn-error')).toBe(true);
    expect(action.classList.contains('btn-primary')).toBe(false);
  });

  it('uses the primary colour for an action that destroys nothing', async () => {
    host.destructive.set(false);
    await show();

    expect(button('Remove computer')?.classList.contains('btn-primary')).toBe(true);
    expect(button('Remove computer')?.classList.contains('btn-error')).toBe(false);
  });

  it('starts with the keyboard on Cancel, so Enter cancels', async () => {
    await show();

    expect(document.activeElement).toBe(button('Cancel'));
    button('Cancel')?.click();
    await fixture.whenStable();
    expect(host.dismissed()).toBe(1);
    expect(host.confirmed()).toBe(0);
    expect(dialog()).toBeNull();
  });

  it('confirms once per press of the action', async () => {
    await show();

    button('Remove computer')?.click();
    await fixture.whenStable();
    expect(host.confirmed()).toBe(1);
    expect(host.dismissed()).toBe(0);
    expect(dialog()).not.toBeNull();
  });

  it('cancels on Escape and on a click on the backdrop, not on a click inside', async () => {
    await show();
    dialog()
      ?.querySelector<HTMLElement>('.cloud-confirm-body')
      ?.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    dialog()?.querySelector<HTMLElement>('.cloud-confirm-body')?.click();
    await fixture.whenStable();
    expect(host.dismissed()).toBe(0);

    pressEscape();
    await fixture.whenStable();
    expect(host.dismissed()).toBe(1);

    await show();
    clickBackdrop();
    await fixture.whenStable();
    expect(host.dismissed()).toBe(2);
    expect(dialog()).toBeNull();
  });

  it('does not cancel a press that began inside the dialog and ended on the backdrop', async () => {
    await show();

    dialog()
      ?.querySelector<HTMLElement>('.cloud-confirm-body')
      ?.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    dialog()?.dispatchEvent(new Event('click', { bubbles: true }));
    await fixture.whenStable();
    expect(host.dismissed()).toBe(0);
  });

  it('shows the busy label, disables both buttons and ignores Escape and the backdrop while it runs', async () => {
    await show();
    host.busy.set(true);
    await fixture.whenStable();

    expect(dialog()?.getAttribute('aria-busy')).toBe('true');
    expect(button('Removing…')).toBeDefined();
    expect(button('Remove computer')).toBeUndefined();
    expect(dialog()?.querySelector('.loading-spinner')).not.toBeNull();
    expect(dialog()?.querySelector<HTMLFieldSetElement>('fieldset')?.disabled).toBe(true);
    expect(button('Cancel')?.matches(':disabled')).toBe(true);
    expect(button('Removing…')?.matches(':disabled')).toBe(true);

    pressEscape();
    clickBackdrop();
    button('Removing…')?.click();
    await fixture.whenStable();
    expect(host.dismissed()).toBe(0);
    expect(host.confirmed()).toBe(0);
    expect(dialog()).not.toBeNull();
  });

  it('keeps a failure in the dialog as text and lets the person try again', async () => {
    await show();
    button('Remove computer')?.click();
    host.busy.set(true);
    await fixture.whenStable();
    host.busy.set(false);
    host.problem.set('Cloud could not remove this computer.');
    await fixture.whenStable();

    const problem = dialog()?.querySelector('[role="alert"]');
    expect(problem?.textContent?.trim()).toBe('Cloud could not remove this computer.');
    expect(dialog()).not.toBeNull();
    expect(button('Remove computer')?.matches(':disabled')).toBe(false);
    button('Remove computer')?.click();
    await fixture.whenStable();
    expect(host.confirmed()).toBe(2);
  });

  it('takes the notice of an earlier action away when it opens', async () => {
    const notices = TestBed.inject(CloudNotices);
    notices.show({ key: 'cloud.teams.members.removed', params: { name: 'Dana' } });
    await show();

    expect(notices.message()).toBeNull();
  });

  it('returns the keyboard to what opened it', async () => {
    await show();
    button('Cancel')?.click();
    await fixture.whenStable();
    await Promise.resolve();

    expect(document.activeElement).toBe(element.querySelector('#opener'));
  });
});

import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { PkWizard, PkWizardFrame, type PkWizardStep } from './wizard';

@Component({
  imports: [PkWizard, PkWizardFrame],
  template: `
    <pk-wizard
      [steps]="steps()"
      stepsLabel="Setup steps"
      doneLabel="Done"
      closeLabel="Close"
      [progressLabel]="progress()"
      (stepSelected)="selected.set($event)"
      (closed)="closed.set(true)"
    >
      <span brand>Add a computer</span>
      <pk-wizard-step heading="Connect" [lead]="lead()">
        <p class="content">Waiting</p>
        <button foot type="button">Continue</button>
      </pk-wizard-step>
    </pk-wizard>
  `,
})
class Host {
  readonly steps = signal<readonly PkWizardStep[]>([
    { id: 'where', title: 'Where', sub: 'Desktop or server', state: 'done', reachable: true },
    { id: 'connect', title: 'Connect', state: 'now', reachable: true },
    { id: 'models', title: 'Models', state: 'todo' },
  ]);
  readonly lead = signal('Run the setup.');
  readonly progress = signal('');
  readonly selected = signal('');
  readonly closed = signal(false);
}

describe('PkWizard', () => {
  function render() {
    const fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
    return { fixture, root: fixture.nativeElement as HTMLElement };
  }

  it('lists the steps with the one in progress marked and a check on the finished one', () => {
    const { root } = render();
    const steps = [...root.querySelectorAll('.pk-wizard-step')];
    expect(steps.map((step) => step.getAttribute('data-step-id'))).toEqual(['where', 'connect', 'models']);
    expect(steps[0].classList.contains('done')).toBe(true);
    expect(steps[0].querySelector('pk-icon')?.getAttribute('aria-label')).toBe('Done');
    expect(steps[1].getAttribute('aria-current')).toBe('step');
    expect(steps[2].querySelector('.num')?.textContent?.trim()).toBe('3');
    expect(root.querySelector('nav')?.getAttribute('aria-label')).toBe('Setup steps');
    expect(root.querySelector('.pk-wizard-brand')?.textContent).toBe('Add a computer');
  });

  it('offers a reachable step as a button, and neither the current one nor an unreachable one', () => {
    const { fixture, root } = render();
    const buttons = [...root.querySelectorAll<HTMLButtonElement>('.pk-wizard-step button')];
    expect(buttons.map((button) => button.textContent?.trim())).toEqual(['WhereDesktop or server']);
    buttons[0].click();
    expect(fixture.componentInstance.selected()).toBe('where');
  });

  it('closes from its close button', () => {
    const { fixture, root } = render();
    const close = root.querySelector<HTMLButtonElement>('.pk-wizard-close');
    expect(close?.getAttribute('aria-label')).toBe('Close');
    close?.click();
    expect(fixture.componentInstance.closed()).toBe(true);
  });

  it('leaves the rail out when there are no steps', () => {
    const { fixture, root } = render();
    fixture.componentInstance.steps.set([]);
    fixture.detectChanges();
    expect(root.querySelector('nav')).toBeNull();
    expect(root.querySelector('pk-wizard')?.classList.contains('pk-wizard-single')).toBe(true);
    expect(root.querySelector('.pk-wizard-card .content')?.textContent).toBe('Waiting');
  });

  it('adds the one-line progress and its bar only when the caller opts in with a label', () => {
    const { fixture, root } = render();
    expect(root.querySelector('.pk-wizard-progress')).toBeNull();
    expect(root.querySelector('nav')?.classList.contains('pk-wizard-rail-compact')).toBe(false);

    fixture.componentInstance.progress.set('Step 2 of 3 · Connect');
    fixture.detectChanges();
    expect(root.querySelector('nav')?.classList.contains('pk-wizard-rail-compact')).toBe(true);
    expect(root.querySelector('.pk-wizard-progress-label')?.textContent).toBe('Step 2 of 3 · Connect');
    const bar = root.querySelector<HTMLElement>('.pk-wizard-bar > span');
    expect(bar?.style.width.startsWith('66.6')).toBe(true);
    // The row of steps is still in the markup: a wide window keeps the rail, only the narrow layout swaps it for the line.
    expect(root.querySelectorAll('.pk-wizard-step')).toHaveLength(3);
  });

  it('frames a step with its heading, lead, content and foot', () => {
    const { fixture, root } = render();
    expect(root.querySelector('.pk-wizard-frame > h1')?.textContent).toBe('Connect');
    expect(root.querySelector('.pk-wizard-frame > .lead')?.textContent).toBe('Run the setup.');
    expect(root.querySelector('.pk-wizard-frame > .foot button')?.textContent).toBe('Continue');
    fixture.componentInstance.lead.set('');
    fixture.detectChanges();
    expect(root.querySelector('.pk-wizard-frame > .lead')).toBeNull();
  });
});

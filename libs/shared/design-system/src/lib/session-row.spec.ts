import { Component, signal, type TemplateRef, viewChild } from '@angular/core';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { PkSessionRow, type PkSessionStatus } from './session-row';

@Component({
  imports: [PkSessionRow],
  template: `
    <div
      pkSessionRow
      sessionId="t1"
      label="Fix the build"
      activity="running"
      [status]="status()"
      [context]="context()"
      [stateLabel]="stateLabel()"
      [stateTitle]="stateTitle()"
      [titleEditor]="editing() ? editor : undefined"
      [nativeButtonKeys]="nativeButtonKeys()"
      (activated)="activated.push($event)"
    >
      <ng-template #editor><input class="rename" /></ng-template>
      <span class="acts" sessionActions>
        <button type="button" class="act">Archive</button>
        <details><summary>More</summary></details>
        <a class="link" href="#docs">Docs</a>
      </span>
      <span class="sum" sessionSummary>12 messages</span>
      <span class="chip" sessionMeta>worktree</span>
    </div>
  `,
})
class Host {
  readonly status = signal<PkSessionStatus>({ kind: 'running', label: 'Running', tone: 'run' });
  readonly context = signal<number | null>(null);
  readonly stateLabel = signal('Running');
  readonly stateTitle = signal('Running');
  readonly editing = signal(false);
  readonly nativeButtonKeys = signal(false);
  readonly editor = viewChild.required<TemplateRef<unknown>>('editor');
  readonly activated: string[] = [];
}

describe('PkSessionRow', () => {
  let fixture: ComponentFixture<Host>;
  let row: HTMLElement;

  const press = (key: string, target: Element = row): KeyboardEvent => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
    target.dispatchEvent(event);
    return event;
  };

  beforeEach(() => {
    fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
    row = fixture.nativeElement.querySelector('[pkSessionRow]');
  });

  it('is a focusable button that carries the session, its activity and the selection', () => {
    expect(row.className).toContain('pk-thread group cursor-pointer');
    expect(row.getAttribute('role')).toBe('button');
    expect(row.getAttribute('tabindex')).toBe('0');
    expect(row.getAttribute('data-thread')).toBe('t1');
    expect(row.getAttribute('data-state')).toBe('running');
    expect(row.hasAttribute('aria-current')).toBe(false);
    expect(row.hasAttribute('aria-label')).toBe(false);
  });

  it('activates on a click and on Enter, and leaves Enter and Space to the browser', () => {
    row.click();
    const enter = press('Enter');
    const space = press(' ');
    expect(fixture.componentInstance.activated).toEqual(['t1', 't1']);
    expect(enter.defaultPrevented).toBe(false);
    expect(space.defaultPrevented).toBe(false);
  });

  it('with the keys of a native button, Space activates too and neither key reaches the browser', () => {
    fixture.componentInstance.nativeButtonKeys.set(true);
    fixture.detectChanges();
    const enter = press('Enter');
    const space = press(' ');
    expect(fixture.componentInstance.activated).toEqual(['t1', 't1']);
    expect(enter.defaultPrevented).toBe(true);
    expect(space.defaultPrevented).toBe(true);
  });

  it('leaves a click or a key on its buttons and menus alone, and takes one on a link', () => {
    fixture.componentInstance.nativeButtonKeys.set(true);
    fixture.detectChanges();
    const button = row.querySelector<HTMLElement>('.act')!;
    button.click();
    row.querySelector<HTMLElement>('summary')!.click();
    expect(press('Enter', button).defaultPrevented).toBe(false);
    expect(press(' ', button).defaultPrevented).toBe(false);
    expect(fixture.componentInstance.activated).toEqual([]);
    row.querySelector<HTMLElement>('.link')!.click();
    expect(fixture.componentInstance.activated).toEqual(['t1']);
  });

  it('shows the title editor in place of the title and does not activate while it is shown', () => {
    expect(row.querySelector('.title')?.textContent).toBe('Fix the build');
    fixture.componentInstance.editing.set(true);
    fixture.detectChanges();
    expect(row.querySelector('.title')).toBeNull();
    row.click();
    press('Enter', row.querySelector('.rename')!);
    expect(fixture.componentInstance.activated).toEqual([]);
  });

  it('names the state mark with the text it is given and shows the context share of a run', () => {
    const ring = row.querySelector<HTMLElement>('pk-run-ring.run-ring')!;
    expect(ring.getAttribute('aria-label')).toBe('Running');
    expect(ring.title).toBe('Running');
    expect(row.querySelector('.lbl')?.textContent?.trim()).toBe('Running');
    fixture.componentInstance.context.set(42);
    fixture.componentInstance.stateLabel.set('Running, context 42% full');
    fixture.componentInstance.stateTitle.set('Running · context 42% full');
    fixture.detectChanges();
    expect(ring.getAttribute('aria-label')).toBe('Running, context 42% full');
    expect(ring.title).toBe('Running · context 42% full');
    expect(row.querySelector('.lbl')?.textContent?.replace(/\s+/g, ' ').trim()).toBe('Running · 42%');
    fixture.componentInstance.status.set({ kind: 'waiting', label: 'Waiting for you', tone: 'wait' });
    fixture.componentInstance.stateLabel.set('Waiting for your answer');
    fixture.detectChanges();
    const mark = row.querySelector<HTMLElement>('[data-testid="thread-state"]')!;
    expect(mark.getAttribute('data-kind')).toBe('waiting');
    expect(mark.getAttribute('aria-label')).toBe('Waiting for your answer');
    expect(row.querySelector('.st')?.getAttribute('data-tone')).toBe('wait');
  });

  it('keeps the order of a row: title, actions, summary, then the status line with the caller’s marks', () => {
    expect([...row.children].map((child) => child.className)).toEqual(['title', 'acts', 'sum', 'f']);
    expect(row.querySelector('.f > .st + .chip')).not.toBeNull();
  });
});

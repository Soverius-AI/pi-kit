import { TestBed } from '@angular/core/testing';
import { Language } from '@pi-kit/i18n';
import { PkApproval } from './approval';

describe('translated approval controls', () => {
  it('updates default labels on an existing view without translating the supplied question', async () => {
    const language = TestBed.inject(Language);
    await language.activate('en');
    const fixture = TestBed.createComponent(PkApproval);
    fixture.componentRef.setInput('question', 'User supplied question?');
    fixture.detectChanges();
    expect(
      [...fixture.nativeElement.querySelectorAll('button')].map((b: HTMLButtonElement) => b.textContent?.trim()),
    ).toEqual(['Deny', 'Allow']);
    await language.activate('de');
    fixture.detectChanges();
    expect(
      [...fixture.nativeElement.querySelectorAll('button')].map((b: HTMLButtonElement) => b.textContent?.trim()),
    ).toEqual(['Ablehnen', 'Zulassen']);
    expect(fixture.nativeElement.textContent).toContain('User supplied question?');
    fixture.componentRef.setInput('allowLabel', 'Run my command');
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Run my command');
    await language.activate('en');
  });
});

describe('folded fine print', () => {
  it('keeps the detail in view and the fine print closed, as it was given, until opened', async () => {
    const fixture = TestBed.createComponent(PkApproval);
    const el = fixture.nativeElement as HTMLElement;
    fixture.componentRef.setInput('question', 'Allow NOTES_LIST via apps?');
    fixture.componentRef.setInput('detail', 'New in this room: NOTES_LIST');
    await fixture.whenStable();
    expect(el.querySelector('details')).toBeNull();
    const text = '{\n  "tools": [\n    {\n      "tool_slug": "NOTES_LIST"\n    }\n  ]\n}';
    fixture.componentRef.setInput('more', { label: 'All arguments', text });
    await fixture.whenStable();
    const details = el.querySelector('details') as HTMLDetailsElement;
    expect(details.open).toBe(false);
    expect(details.querySelector('summary')?.textContent?.trim()).toBe('All arguments');
    expect(details.querySelector('pre')?.textContent).toBe(text);
    expect(el.querySelector('.detail')?.textContent).toBe('New in this room: NOTES_LIST');
  });
});

describe('the hint line', () => {
  it('marks a keyboard-only hint for touch screens to leave out, and shows every other hint as it is', async () => {
    const fixture = TestBed.createComponent(PkApproval);
    const el = fixture.nativeElement as HTMLElement;
    fixture.componentRef.setInput('question', 'Allow this action?');
    fixture.componentRef.setInput('hint', '↑ ↓ move, Enter or a number picks, Esc cancels');
    await fixture.whenStable();
    expect(el.querySelector('.hint')?.classList.contains('keys')).toBe(false);
    fixture.componentRef.setInput('keyboardHint', true);
    await fixture.whenStable();
    expect(el.querySelector('.hint.keys')?.textContent).toContain('Esc cancels');
    expect(el.querySelector('.from')).toBeNull();
  });
});

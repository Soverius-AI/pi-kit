import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { PkSelectTrigger } from './select-trigger';

@Component({
  imports: [PkSelectTrigger],
  template: `
    <button pkSelectTrigger dir="rtl" aria-haspopup="dialog" [attr.aria-expanded]="open()" (click)="open.set(!open())">
      <span leading aria-hidden="true"></span>
      {{ value() }}
    </button>
  `,
})
class Host {
  readonly value = signal('בחירת ספק');
  readonly open = signal(false);
}

describe('PkSelectTrigger', () => {
  it('keeps the leading mark and one decorative chevron outside the changing label', () => {
    const fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
    const button = (fixture.nativeElement as HTMLElement).querySelector('button')!;
    const label = button.querySelector('.pk-select-value')!;
    expect(button.type).toBe('button');
    expect(label.textContent?.trim()).toBe('בחירת ספק');
    expect(label.previousElementSibling?.hasAttribute('leading')).toBe(true);
    expect(label.nextElementSibling?.matches('pk-icon.chev[aria-hidden="true"]')).toBe(true);
    button.click();
    fixture.componentInstance.value.set('local-model-with-a-long-identifier');
    fixture.detectChanges();
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(label.getAttribute('dir')).toBe('auto');
    expect(label.textContent?.trim()).toBe('local-model-with-a-long-identifier');
    expect(button.querySelectorAll('pk-icon')).toHaveLength(1);
  });
});

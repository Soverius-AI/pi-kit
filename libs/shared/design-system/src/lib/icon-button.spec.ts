import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { PkIconButton } from './icon-button';

@Component({
  imports: [PkIconButton],
  template: `
    <pk-icon-button
      icon="home"
      shape="circle"
      testId="go-home"
      [label]="label()"
      [disabled]="disabled()"
      [expanded]="expanded()"
      (click)="clicks.set(clicks() + 1)"
    />
  `,
})
class Host {
  readonly label = signal('Home');
  readonly disabled = signal(false);
  readonly expanded = signal<boolean | undefined>(undefined);
  readonly clicks = signal(0);
}

describe('PkIconButton', () => {
  it('is a labelled button that passes clicks on and none while disabled', () => {
    const fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
    const button = (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('[data-testid=go-home]');
    expect(button?.getAttribute('aria-label')).toBe('Home');
    expect(button?.classList.contains('btn-circle')).toBe(true);
    expect(button?.hasAttribute('aria-expanded')).toBe(false);
    button?.click();
    expect(fixture.componentInstance.clicks()).toBe(1);
    fixture.componentInstance.disabled.set(true);
    fixture.componentInstance.expanded.set(true);
    fixture.detectChanges();
    button?.click();
    expect(fixture.componentInstance.clicks()).toBe(1);
    expect(button?.getAttribute('aria-expanded')).toBe('true');
  });
});

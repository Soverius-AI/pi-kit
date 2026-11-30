import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { PkSlider } from './slider';

@Component({
  imports: [PkSlider],
  template: `<pk-slider
    label="Volume"
    testId="volume"
    [max]="200"
    [value]="value()"
    (valueChange)="value.set($event)"
  />`,
})
class Host {
  readonly value = signal(50);
}

describe('PkSlider', () => {
  it('shows the value, fills the track up to it and reports what is dragged', () => {
    const fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
    const input = (fixture.nativeElement as HTMLElement).querySelector<HTMLInputElement>('[data-testid=volume]');
    expect(input?.getAttribute('aria-label')).toBe('Volume');
    expect(input?.value).toBe('50');
    expect(input?.style.getPropertyValue('--fill')).toBe('25%');
    if (input) input.value = '150';
    input?.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(fixture.componentInstance.value()).toBe(150);
    expect(input?.style.getPropertyValue('--fill')).toBe('75%');
  });
});

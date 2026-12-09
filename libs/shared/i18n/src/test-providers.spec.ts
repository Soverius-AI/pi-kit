import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';

@Component({
  imports: [TranslocoPipe],
  template: `{{ 'cloud.common.close' | transloco }} · {{ 'settings.language.heading' | transloco }}`,
})
class CloudHost {}

describe('test providers', () => {
  it('render a component with the Cloud catalog beside the main one, in both languages', () => {
    const fixture = TestBed.createComponent(CloudHost);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toBe('Close · Language');
    TestBed.inject(TranslocoService).setActiveLang('de');
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toBe('Schließen · Sprache');
  });
});

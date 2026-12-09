import { TestBed } from '@angular/core/testing';
import { FlaskIcon } from './flask-icon';

describe('FlaskIcon', () => {
  it('draws no markup of its own and carries the level for the stylesheet', () => {
    const fixture = TestBed.createComponent(FlaskIcon);
    fixture.componentRef.setInput('level', 'xhigh');
    fixture.detectChanges();
    const el: HTMLElement = fixture.nativeElement;
    expect(el.classList).toContain('pk-flask');
    expect(el.getAttribute('data-level')).toBe('xhigh');
    expect(el.getAttribute('aria-hidden')).toBe('true');
    expect(el.childElementCount).toBe(0);
  });
});

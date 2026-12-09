import { TestBed } from '@angular/core/testing';
import { PkScrollToLatest } from './scroll-to-latest';

describe('PkScrollToLatest', () => {
  it('is a button with the text and the name it is given, and says when it is pressed', () => {
    const fixture = TestBed.createComponent(PkScrollToLatest);
    fixture.componentRef.setInput('label', 'Scroll to bottom');
    fixture.componentRef.setInput('text', '↓ Latest');
    let pressed = 0;
    fixture.componentInstance.pressed.subscribe(() => pressed++);
    fixture.detectChanges();
    const button: HTMLButtonElement = fixture.nativeElement.querySelector('button');
    expect(button.type).toBe('button');
    expect(button.className).toBe('btn btn-sm shadow-float');
    expect(button.getAttribute('aria-label')).toBe('Scroll to bottom');
    expect(button.textContent?.trim()).toBe('↓ Latest');
    button.click();
    expect(pressed).toBe(1);
  });
});

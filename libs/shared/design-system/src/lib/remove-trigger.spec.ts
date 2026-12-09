import { TestBed } from '@angular/core/testing';
import { PkRemoveTrigger } from './remove-trigger';

describe('PkRemoveTrigger', () => {
  const render = () => {
    const fixture = TestBed.createComponent(PkRemoveTrigger);
    fixture.componentRef.setInput('label', 'Remove Build server');
    let pressed = 0;
    fixture.componentInstance.pressed.subscribe(() => pressed++);
    fixture.detectChanges();
    const button: HTMLButtonElement = fixture.nativeElement.querySelector('button');
    return { fixture, button, pressed: () => pressed };
  };

  it('is a ghost icon button named after what it removes, never a submit button and never filled red', () => {
    const { button } = render();
    expect(button.type).toBe('button');
    expect(button.getAttribute('aria-label')).toBe('Remove Build server');
    expect(button.textContent?.trim()).toBe('');
    expect(button.querySelector('pk-icon')).not.toBeNull();
    expect(button.className).toBe('btn btn-sm btn-square btn-ghost pk-remove-trigger');
  });

  it('follows its name, says when it is pressed, and stays silent while disabled', () => {
    const { fixture, button, pressed } = render();
    button.click();
    expect(pressed()).toBe(1);
    fixture.componentRef.setInput('label', 'Remove Laptop');
    fixture.componentRef.setInput('disabled', true);
    fixture.detectChanges();
    expect(button.getAttribute('aria-label')).toBe('Remove Laptop');
    expect(button.disabled).toBe(true);
    button.click();
    expect(pressed()).toBe(1);
  });
});

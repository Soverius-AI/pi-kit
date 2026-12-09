import { Component, signal, viewChild } from '@angular/core';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { PkSessionSearch } from './session-search';

@Component({
  imports: [PkSessionSearch],
  template: `
    <label pkSessionSearch for="thread-search" [label]="label()" tip="Search threads (⌘K)" [(query)]="query">
      <button type="button" class="filter">Filter</button>
    </label>
  `,
})
class Host {
  readonly label = signal('Search threads');
  readonly query = signal('');
  readonly search = viewChild.required(PkSessionSearch);
}

describe('PkSessionSearch', () => {
  let fixture: ComponentFixture<Host>;
  let label: HTMLLabelElement;
  let input: HTMLInputElement;

  beforeEach(() => {
    fixture = TestBed.createComponent(Host);
    document.body.append(fixture.nativeElement);
    fixture.detectChanges();
    label = fixture.nativeElement.querySelector('label');
    input = fixture.nativeElement.querySelector('input');
  });

  afterEach(() => fixture.nativeElement.remove());

  it('is a label around a search field named by the text it is given', () => {
    expect(label.className).toBe('pk-search');
    expect(label.hasAttribute('role')).toBe(false);
    expect(label.htmlFor).toBe('thread-search');
    expect(input.id).toBe('thread-search');
    expect(label.control).toBe(input);
    expect(input.type).toBe('search');
    expect(input.placeholder).toBe('Search threads');
    expect(input.getAttribute('aria-label')).toBe('Search threads');
    expect([...label.children].map((child) => child.localName)).toEqual(['pk-icon', 'input', 'button']);
  });

  it('hands a click anywhere in the label to its field, and focuses the field on request', () => {
    let clicks = 0;
    input.addEventListener('click', () => clicks++);
    label.querySelector<HTMLElement>('pk-icon')!.click();
    expect(clicks).toBe(1);
    fixture.componentInstance.search().focus();
    expect(document.activeElement).toBe(input);
  });

  it('carries the query both ways', () => {
    input.value = 'build';
    input.dispatchEvent(new Event('input'));
    expect(fixture.componentInstance.query()).toBe('build');
    fixture.componentInstance.query.set('deploy');
    fixture.detectChanges();
    expect(input.value).toBe('deploy');
  });
});

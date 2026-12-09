import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { CloudHeader, CloudHeaderPartTemplate, type CloudHeaderPart } from './cloud-header';

@Component({
  imports: [CloudHeaderPartTemplate],
  template: `
    @if (shown()) {
      <ng-template [pkCloudHeader]="part()"><button type="button">Refresh</button></ng-template>
    }
    <ng-template pkCloudHeader="details"><span>Connected</span></ng-template>
  `,
})
class Page {
  readonly shown = signal(true);
  readonly part = signal<CloudHeaderPart>('actions');
}

describe('CloudHeader', () => {
  const page = async () => {
    TestBed.resetTestingModule();
    const fixture = TestBed.createComponent(Page);
    await fixture.whenStable();
    return { fixture, header: TestBed.inject(CloudHeader) };
  };

  it('holds nothing until a page offers a part', () => {
    TestBed.resetTestingModule();
    const header = TestBed.inject(CloudHeader);
    expect(header.details()).toBeNull();
    expect(header.actions()).toBeNull();
  });

  it('offers the details and the actions a page declares, each with its own content', async () => {
    const { fixture, header } = await page();
    const details = header.details()!.createEmbeddedView({});
    const actions = header.actions()!.createEmbeddedView({});
    details.detectChanges();
    actions.detectChanges();
    expect((details.rootNodes[0] as HTMLElement).textContent).toBe('Connected');
    expect((actions.rootNodes[0] as HTMLElement).textContent).toBe('Refresh');
    details.destroy();
    actions.destroy();
    fixture.destroy();
  });

  it('takes a part back when the page stops declaring it', async () => {
    const { fixture, header } = await page();
    fixture.componentInstance.shown.set(false);
    await fixture.whenStable();
    expect(header.actions()).toBeNull();
    expect(header.details()).not.toBeNull();
  });

  it('moves a template when the page names another part for it', async () => {
    const { fixture, header } = await page();
    const actions = header.actions();
    fixture.componentInstance.part.set('details');
    await fixture.whenStable();
    expect(header.actions()).toBeNull();
    expect(header.details()).toBe(actions);
  });

  it('clears the header when the page is destroyed, and keeps what the next page already offered', async () => {
    const first = await page();
    const next = TestBed.createComponent(Page);
    await next.whenStable();
    const offered = first.header.actions();
    first.fixture.destroy();
    expect(first.header.actions()).toBe(offered);
    next.destroy();
    expect(first.header.actions()).toBeNull();
    expect(first.header.details()).toBeNull();
  });
});

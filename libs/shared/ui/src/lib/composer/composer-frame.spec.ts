import { Component, signal } from '@angular/core';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import type { Attachment } from '@copilotkit/angular';
import { PkLightboxService } from '@pi-kit/design-system';
import { ChatComposerFrame } from './composer-frame';

@Component({
  imports: [ChatComposerFrame],
  template: `
    <pk-chat-composer-frame
      [mode]="mode()"
      [branchLabel]="branchLabel()"
      branchHint="Your message becomes a sibling of turn 3."
      cancelBranchLabel="Cancel branching"
      cancelBranchTitle="Cancel branching (Esc)"
      [hasChips]="hasChips()"
      [attachments]="attachments()"
      (removeAttachment)="removed.push($event)"
      (cancelBranch)="cancelled = cancelled + 1"
    >
      @if (hasChips()) {
        <span composerChip class="chip">pdf-tools</span>
      }
      <textarea class="field"></textarea>
    </pk-chat-composer-frame>
  `,
})
class Host {
  readonly mode = signal<'shell' | 'prompt'>('prompt');
  readonly branchLabel = signal('');
  readonly hasChips = signal(false);
  readonly attachments = signal<Attachment[]>([]);
  readonly removed: string[] = [];
  cancelled = 0;
}

describe('ChatComposerFrame', () => {
  let fixture: ComponentFixture<Host>;
  let root: HTMLElement;
  const image: Attachment = {
    id: 'a1',
    filename: 'shot.png',
    type: 'image',
    source: { type: 'data', value: 'AAAA', mimeType: 'image/png' },
    status: 'ready',
  };

  beforeEach(() => {
    fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
    root = fixture.nativeElement;
  });

  it('puts the chip strip and the caller’s field in the composer well, with the strip marked empty', () => {
    const well = root.querySelector('pk-chat-composer-frame > pk-composer-well')!;
    const strip = well.querySelector<HTMLElement>('[data-testid="chip-strip"]')!;
    expect(strip.className).toBe('pk-chip-strip empty');
    expect(strip.querySelector('copilot-chat-attachment-queue')).not.toBeNull();
    expect(well.querySelector('.pk-chip-strip ~ .field')).not.toBeNull();
    expect(well.querySelector('[role="status"]')).toBeNull();
  });

  it('passes the mode to the well', () => {
    const well = root.querySelector<HTMLElement>('pk-composer-well')!;
    expect(well.getAttribute('data-mode')).toBe('prompt');
    fixture.componentInstance.mode.set('shell');
    fixture.detectChanges();
    expect(well.getAttribute('data-mode')).toBe('shell');
  });

  it('shows the branch banner with the texts it is given and says when branching is cancelled', () => {
    fixture.componentInstance.branchLabel.set('Branching from turn 3');
    fixture.detectChanges();
    const banner = root.querySelector<HTMLElement>('[role="status"]')!;
    expect(banner.querySelector('.badge')?.textContent).toBe('Branching from turn 3');
    expect(banner.querySelector('.muted')?.textContent).toBe('Your message becomes a sibling of turn 3.');
    const cancel = banner.querySelector<HTMLButtonElement>('button')!;
    expect(cancel.type).toBe('button');
    expect(cancel.getAttribute('aria-label')).toBe('Cancel branching');
    expect(cancel.title).toBe('Cancel branching (Esc)');
    cancel.click();
    expect(fixture.componentInstance.cancelled).toBe(1);
    expect(root.querySelector('[role="status"] + .pk-chip-strip')).not.toBeNull();
  });

  it('is not empty with a chip or an attachment, and shows the chips before the attachments', () => {
    fixture.componentInstance.hasChips.set(true);
    fixture.detectChanges();
    const strip = root.querySelector<HTMLElement>('.pk-chip-strip')!;
    expect(strip.classList.contains('empty')).toBe(false);
    expect(strip.querySelector('.chip + copilot-chat-attachment-queue')).not.toBeNull();
    fixture.componentInstance.hasChips.set(false);
    fixture.componentInstance.attachments.set([image]);
    fixture.detectChanges();
    expect(strip.classList.contains('empty')).toBe(false);
    expect(strip.querySelector('copilot-chat-attachment-queue img')).not.toBeNull();
  });

  it('opens an attached image in the lightbox when it is clicked', () => {
    const open = vi.spyOn(TestBed.inject(PkLightboxService), 'open');
    fixture.componentInstance.attachments.set([image]);
    fixture.detectChanges();
    const picture = root.querySelector<HTMLImageElement>('copilot-chat-attachment-queue img')!;
    picture.click();
    expect(open).toHaveBeenCalledWith({ src: picture.src, caption: picture.alt || picture.title || '' });
  });
});

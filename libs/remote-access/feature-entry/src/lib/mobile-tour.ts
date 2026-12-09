import { Component, ElementRef, output, signal, viewChild } from '@angular/core';
import { PkIcon } from '@pi-kit/design-system';
import { TranslocoPipe } from '@pi-kit/i18n';

const stops = [
  {
    scene: 'connect',
    title: 'cloud.access.tour.steps.pair.title',
    description: 'cloud.access.tour.steps.pair.body',
  },
  {
    scene: 'team',
    title: 'cloud.access.entry.joinHeading',
    description: 'cloud.access.tour.steps.team.body',
  },
  {
    scene: 'session',
    title: 'cloud.access.tour.steps.session.title',
    description: 'cloud.access.tour.steps.session.body',
  },
] as const satisfies readonly {
  scene: 'connect' | 'team' | 'session';
  title: string;
  description: string;
}[];

@Component({
  selector: 'pk-mobile-tour',
  imports: [PkIcon, TranslocoPipe],
  templateUrl: './mobile-tour.html',
  styleUrl: './mobile-tour.css',
})
export class MobileTour {
  readonly finished = output();
  protected readonly stops = stops;
  protected readonly active = signal(0);
  private readonly track = viewChild.required<ElementRef<HTMLDivElement>>('track');

  protected readPage(): void {
    const track = this.track().nativeElement;
    if (track.clientWidth) {
      const visible = Math.round(Math.abs(track.scrollLeft) / track.clientWidth);
      this.active.set(Math.min(this.stops.length - 1, visible));
    }
  }

  protected go(index: number): void {
    const next = Math.max(0, Math.min(this.stops.length - 1, index));
    this.track().nativeElement.children[next]?.scrollIntoView({
      block: 'nearest',
      inline: 'start',
      behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
    });
  }

  protected advance(): void {
    if (this.active() === this.stops.length - 1) this.finished.emit();
    else this.go(this.active() + 1);
  }
}

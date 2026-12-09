import { AfterViewInit, Component, ElementRef, OnDestroy, input, output, signal, viewChild } from '@angular/core';

export interface QrCameraLabels {
  readonly preview: string;
  readonly chooseImage: string;
  readonly opening: string;
  readonly scanning: string;
  readonly invalid: string;
  readonly unreadable: string;
  readonly unavailable: string;
  readonly blocked: string;
}

type QrCameraStatus = Exclude<keyof QrCameraLabels, 'preview' | 'chooseImage'>;

@Component({
  selector: 'pk-qr-camera',
  template: `
    <video #video autoplay muted playsinline [attr.aria-label]="labels().preview" [hidden]="!preview()"></video>
    @if (allowImage()) {
      <input #file type="file" accept="image/*" hidden (change)="scanImage(file.files?.[0]); file.value = ''" />
      <button type="button" class="btn btn-sm" (click)="file.click()">{{ labels().chooseImage }}</button>
    }
    <p class="notice" role="status">{{ labels()[status()] }}</p>
  `,
  styles: `
    video {
      display: block;
      inline-size: 100%;
      max-block-size: 35vh;
      aspect-ratio: 4 / 3;
      object-fit: cover;
      background: var(--pk-desk);
      border-radius: 0.5rem;
    }
    [hidden] {
      display: none;
    }
  `,
  host: { '(document:visibilitychange)': 'onVisibility()' },
})
export class QrCamera implements AfterViewInit, OnDestroy {
  readonly accepts = input.required<(value: string) => boolean>();
  readonly labels = input.required<QrCameraLabels>();
  readonly allowImage = input(false);
  readonly dismissed = output();
  readonly scanned = output<string>();

  protected readonly preview = signal(false);
  protected readonly status = signal<QrCameraStatus>('opening');
  private readonly video = viewChild.required<ElementRef<HTMLVideoElement>>('video');
  private readonly lifecycle = new AbortController();
  private readonly decoder = import('jsqr').then(({ default: decode }) => decode);
  private readonly canvas = document.createElement('canvas');
  private stream?: MediaStream;
  private frame = 0;

  ngAfterViewInit(): void {
    void this.openCamera();
  }

  protected onVisibility(): void {
    if (document.hidden && this.stream) this.dismissed.emit();
  }

  protected async scanImage(file: File | undefined): Promise<void> {
    if (!file) return;
    try {
      const [decode, image] = await Promise.all([this.decoder, createImageBitmap(file)]);
      try {
        if (this.lifecycle.signal.aborted) return;
        if (!this.read(decode, image, image.width, image.height)) this.status.set('invalid');
      } finally {
        image.close();
      }
    } catch {
      if (!this.lifecycle.signal.aborted) this.status.set('unreadable');
    }
  }

  private async openCamera(): Promise<void> {
    if (!navigator.mediaDevices?.getUserMedia) {
      this.status.set('unavailable');
      return;
    }
    try {
      const decode = await this.decoder;
      if (this.lifecycle.signal.aborted) return;
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 720 } },
      });
      if (this.lifecycle.signal.aborted) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      this.stream = stream;
      const video = this.video().nativeElement;
      video.srcObject = stream;
      await video.play();
      if (this.lifecycle.signal.aborted) return;
      this.preview.set(true);
      this.status.set('scanning');
      let last = -Infinity;
      const scan = (now: number): void => {
        if (this.lifecycle.signal.aborted) return;
        if (now - last >= 180 && video.readyState >= 2 && video.videoWidth) {
          last = now;
          if (this.read(decode, video, video.videoWidth, video.videoHeight)) return;
        }
        this.frame = requestAnimationFrame(scan);
      };
      this.frame = requestAnimationFrame(scan);
    } catch {
      if (this.lifecycle.signal.aborted) return;
      this.releaseCamera();
      this.status.set('blocked');
    }
  }

  private read(
    decode: typeof import('jsqr').default,
    source: CanvasImageSource,
    width: number,
    height: number,
  ): boolean {
    const scale = Math.min(1, 960 / Math.max(width, height));
    this.canvas.width = Math.max(1, Math.round(width * scale));
    this.canvas.height = Math.max(1, Math.round(height * scale));
    const context = this.canvas.getContext('2d', { willReadFrequently: true });
    if (!context) return false;
    context.drawImage(source, 0, 0, this.canvas.width, this.canvas.height);
    const image = context.getImageData(0, 0, this.canvas.width, this.canvas.height);
    const result = decode(image.data, image.width, image.height);
    if (!result) return false;
    if (!this.accepts()(result.data)) {
      this.status.set('invalid');
      return false;
    }
    this.stopScanning();
    this.scanned.emit(result.data);
    return true;
  }

  private releaseCamera(): void {
    cancelAnimationFrame(this.frame);
    this.stream?.getTracks().forEach((track) => track.stop());
    this.stream = undefined;
  }

  ngOnDestroy(): void {
    this.stopScanning();
  }

  private stopScanning(): void {
    this.lifecycle.abort();
    this.releaseCamera();
  }
}

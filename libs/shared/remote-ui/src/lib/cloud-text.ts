import { Injectable, Pipe, type PipeTransform, inject } from '@angular/core';
import { Language } from '@pi-kit/i18n';
import type { CloudMessage } from '@pi-kit/remote-cloud-http';

@Injectable({ providedIn: 'root' })
export class CloudText {
  private readonly language = inject(Language);

  show(message: CloudMessage | null | undefined): string {
    if (!message) return '';
    if ('text' in message) return message.text;
    const text = this.language.t(message.key, { ...message.params });
    return message.fallback && (text === message.key || !text.trim()) ? this.show(message.fallback) : text;
  }
}

@Pipe({ name: 'cloudText', pure: false })
export class CloudTextPipe implements PipeTransform {
  private readonly text = inject(CloudText);

  transform(message: CloudMessage | null | undefined): string {
    return this.text.show(message);
  }
}

import { Component } from '@angular/core';
import { TranslocoPipe } from '@pi-kit/i18n';
// eslint-disable-next-line @nx/enforce-module-boundaries -- The workspace manifest defines the Desktop release used for installer URLs.
import { version } from '../../../../../package.json';

/** The installer links of pi-kit Desktop behind one line, for a computer that does not have the app yet; an installed app needs nothing here. */
@Component({
  selector: 'pk-desktop-download',
  imports: [TranslocoPipe],
  template: `
    <details class="download">
      <summary class="cursor-pointer link">{{ 'cloud.workspace.setup.connect.download' | transloco }}</summary>
      <p class="mt-2 text-sm">{{ 'cloud.workspace.setup.connect.downloadHelp' | transloco }}</p>
      @for (platform of platforms; track platform.os) {
        <div class="mt-2 flex flex-wrap items-baseline gap-x-4">
          <strong class="min-w-20">{{ platform.os }}</strong>
          @for (file of platform.files; track file.suffix) {
            <a
              class="link"
              [href]="base + file.suffix"
              [attr.aria-label]="platform.os + ' · ' + file.chip"
              target="_blank"
              rel="noopener noreferrer"
              >{{ file.chip }}</a
            >
          }
        </div>
      }
    </details>
  `,
  styles: `
    :host {
      display: block;
      font-size: 13px;
      line-height: 18px;
    }
  `,
})
export class DesktopDownload {
  // Use the Desktop release built from this package, independently of the Cloud tag.
  protected readonly base = `https://github.com/Soverius-AI/pi-kit/releases/download/v${version}/pi-kit-${version}-`;
  protected readonly platforms = [
    {
      os: 'macOS',
      files: [
        { chip: 'Apple silicon', suffix: 'mac-arm64.dmg' },
        { chip: 'Intel', suffix: 'mac-x64.dmg' },
      ],
    },
    {
      os: 'Windows',
      files: [
        { chip: 'x64', suffix: 'win-x64.exe' },
        { chip: 'ARM64', suffix: 'win-arm64.exe' },
      ],
    },
    {
      os: 'Linux',
      files: [
        { chip: 'x64', suffix: 'linux-x86_64.AppImage' },
        { chip: 'ARM64', suffix: 'linux-arm64.AppImage' },
      ],
    },
  ];
}

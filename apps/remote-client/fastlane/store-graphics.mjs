import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

class StoreGraphics {
  static fastlane = dirname(fileURLToPath(import.meta.url));
  static designSystem = join(StoreGraphics.fastlane, '../../../libs/shared/design-system/src');
  static locales = ['en-US', 'de-DE'];
  static ground = '#141414';

  static mark() {
    return readFileSync(join(StoreGraphics.designSystem, 'brand/mark-gold.svg'), 'utf8').replace(
      /<!--[\s\S]*?-->/g,
      '',
    );
  }

  static font() {
    return readFileSync(join(StoreGraphics.designSystem, 'fonts/inter-variable.woff2')).toString('base64');
  }

  static page(width, height, body, styles = '') {
    return `<!doctype html><meta charset="utf-8"><style>
      @font-face { font-family: Inter; font-weight: 100 900; src: url(data:font/woff2;base64,${StoreGraphics.font()}) format('woff2'); }
      html, body { margin: 0; width: ${width}px; height: ${height}px; background: ${StoreGraphics.ground}; overflow: hidden; }
      body { font-family: Inter, sans-serif; position: relative; }
      ${styles}
    </style>${body}`;
  }

  static icon() {
    return StoreGraphics.page(
      512,
      512,
      `<div class="mark">${StoreGraphics.mark()}</div>`,
      '.mark { position: absolute; left: 54px; top: 36px; width: 404px; height: 404px; } .mark svg { width: 100%; height: 100%; }',
    );
  }

  static featureGraphic(locale) {
    const line = readFileSync(join(StoreGraphics.fastlane, 'metadata', locale, 'subtitle.txt'), 'utf8').trim();
    return StoreGraphics.page(
      1024,
      500,
      `<div class="glow"></div><div class="mark">${StoreGraphics.mark()}</div>
       <div class="text"><h1>pi-kit <span>Remote</span></h1><p>${line}</p></div>`,
      `.glow { position: absolute; inset: 0; background: radial-gradient(620px 420px at 250px 250px, rgb(227 180 87 / .16), transparent 70%); }
       .mark { position: absolute; left: 96px; top: 96px; width: 300px; height: 300px; } .mark svg { width: 100%; height: 100%; }
       .text { position: absolute; left: 432px; top: 0; right: 72px; height: 500px; display: flex; flex-direction: column; justify-content: center; }
       h1 { margin: 0; font-size: 76px; line-height: 1.05; font-weight: 650; letter-spacing: -0.02em; color: #f2efe9; white-space: nowrap; }
       h1 span { color: #e9b44c; }
       p { margin: 22px 0 0; font-size: 31px; line-height: 1.25; font-weight: 450; color: #b6ac9c; }`,
    );
  }

  static async render(browser, html, width, height, target) {
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
    try {
      await page.setContent(html);
      await page.evaluate(() => document.fonts.ready);
      const image = await page.screenshot({ type: 'png', omitBackground: false });
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, image);
    } finally {
      await page.close();
    }
  }

  static async write() {
    const browser = await chromium.launch();
    try {
      for (const locale of StoreGraphics.locales) {
        const images = join(StoreGraphics.fastlane, 'metadata/android', locale, 'images');
        await StoreGraphics.render(browser, StoreGraphics.icon(), 512, 512, join(images, 'icon.png'));
        await StoreGraphics.render(
          browser,
          StoreGraphics.featureGraphic(locale),
          1024,
          500,
          join(images, 'featureGraphic.png'),
        );
      }
    } finally {
      await browser.close();
    }
  }
}

await StoreGraphics.write();

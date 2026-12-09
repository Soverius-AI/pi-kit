import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export class RunnerCapture {
  static async start(browser) {
    const directory = process.env.PI_KIT_RUNNER_CAPTURE_DIR;
    if (!directory) return;
    await mkdir(directory, { recursive: true });
    const size = { width: 1440, height: 810 };
    const context = await browser.newContext({
      locale: 'en-US',
      ignoreHTTPSErrors: true,
      viewport: size,
      recordVideo: { dir: directory, size },
    });
    const start = Date.now();
    const page = await context.newPage();
    const video = page.video();
    const chapters = [];
    const evidence = {};

    return {
      context,
      page,
      evidence,
      async mark(name, focus) {
        await focus?.scrollIntoViewIfNeeded();
        await focus?.evaluate((element) => element.scrollIntoView({ block: 'center', inline: 'nearest' }));
        chapters.push({ name, time: (Date.now() - start) / 1000 });
        await page.screenshot({ path: join(directory, name + '.png'), animations: 'disabled', caret: 'hide' });
      },
      async finish() {
        await context.close();
        await video.saveAs(join(directory, 'browser.webm'));
        await video.delete();
        await writeFile(join(directory, 'capture.json'), JSON.stringify({ chapters, evidence }, null, 2));
      },
    };
  }
}

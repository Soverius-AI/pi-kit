// End to end: generated UI on CopilotKit's own renderer. Run with `pnpm run e2e`. The example extension
// (examples/a2ui-failing-specs, installed into every scratch project by e2e/support/env.mjs) answers a call with an A2UI 1.0 surface; these
// tests look at what the page does with it: CopilotKit's `copilot-generative-ui-activity` draws it with the standard catalog, the surface is
// visible within 500 ms, pi-kit's chat card is the frame, and a click goes back to pi as the user message CopilotKit writes and runs a turn.
// The file's name sorts it before app.e2e.mjs, which ends by killing the backend it restarted. The tests share
// one thread: the first one asks the model for the surface, the others reload it and click it, and stop pi once its answer has begun (what is
// under test is that a click starts a turn, not how long the local model takes to finish it).
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { openApp } from './support/app.mjs';

let app;
before(async () => {
  app = await openApp();
});
after(async () => {
  await app?.close();
});

const HOST = 'copilot-generative-ui-activity';
const FRAME = 'copilot-generative-ui-activity pk-genui-card pk-turn pk-genui-frame';

async function assertFailingSpecs(frame) {
  const table = frame.getByRole('table', { name: 'Failing specs' });
  assert.deepEqual(await table.getByRole('columnheader').allInnerTexts(), ['Spec', 'Assertion', 'Rerun']);
  assert.deepEqual(await table.getByRole('cell').locator('code').allInnerTexts(), [
    'export.spec.ts:41',
    'export.spec.ts:58',
    'download.spec.ts:102',
  ]);
}

/** Waits until pi has finished the run: the composer's stop button is gone (a running tool row has a Stop button of its own, which makes the harness's role query ambiguous). */
const idle = async (page, h, timeout = 240_000) => {
  await page.getByTestId('stop').waitFor({ state: 'detached', timeout });
  await h.settle(600);
};

/** Records, inside the page, when the surface's host appears and when it stops being hidden by CopilotKit's loader (`surface-pending`). */
const observeSurface = (page) =>
  page.evaluate((selector) => {
    window.__surface = {};
    const look = () => {
      const host = document.querySelector(selector);
      const marks = window.__surface;
      if (host && marks.host === undefined) marks.host = performance.now();
      if (
        host &&
        marks.host !== undefined &&
        marks.visible === undefined &&
        !host.classList.contains('surface-pending') &&
        host.querySelector('table tbody tr')
      )
        marks.visible = performance.now();
      requestAnimationFrame(look);
    };
    look();
  }, HOST);

/** Presses a button of the surface and returns the user message CopilotKit made of it, once pi's answer began, then stops pi. */
async function clickAndStop(app, locator) {
  const { page, h } = app;
  const bodies = [];
  const onRequest = (request) => {
    if (request.method() === 'POST' && request.url().includes('/api/copilotkit')) bodies.push(request.postData() ?? '');
  };
  page.on('request', onRequest);
  const turnsBefore = await page.locator('pk-turn[role="user"]').count();
  await locator.click();
  // CopilotKit turns the event into a user turn that says what the user did, and pi starts on it.
  await page.waitForFunction((n) => document.querySelectorAll('pk-turn[role="user"]').length > n, turnsBefore);
  // A fast answer can already have replaced the streamed user id with its persisted session id. Follow the current turn.
  await page.waitForFunction(() => {
    const users = document.querySelectorAll('pk-turn[role="user"]');
    const prompt = users[users.length - 1]?.getAttribute('data-block');
    return (
      !!prompt &&
      [...document.querySelectorAll('pk-turn[role="pi"]')].some((turn) => turn.getAttribute('data-after') === prompt)
    );
  }, undefined);
  page.off('request', onRequest);
  const stop = page.getByTestId('stop');
  if (await stop.count()) {
    await stop.click({ timeout: 1000 }).catch(async (error) => {
      // Completion between the check and the click also satisfies the helper's cleanup.
      if (await stop.count()) throw error;
    });
  }
  await idle(page, h, 60_000);
  assert.equal(await page.locator('pk-turn[role="user"]').count(), turnsBefore + 1, 'one new user turn');
  return {
    runs: bodies.length,
    user: await page.locator('pk-turn[role="user"]').last().innerText(),
  };
}

describe('an A2UI surface is drawn by CopilotKit', () => {
  it('is visible within 500 ms of arriving, in the generated-UI frame, drawn by the standard catalog', async () => {
    const { page, h } = app;
    await h.newThread();
    await observeSurface(page);
    await h.startPrompt('Which e2e specs fail right now? Use the show_failing_specs tool.');
    await page
      .locator('pk-genui-frame')
      .first()
      .waitFor({ timeout: 120_000 })
      .catch(async () => {
        await idle(page, h);
        await h.startPrompt('Call the show_failing_specs tool now.');
        await page.locator('pk-genui-frame').first().waitFor();
      });
    await idle(page, h);
    const marks = await page.evaluate(() => window.__surface);
    assert.ok(
      marks.host !== undefined && marks.visible !== undefined,
      `the surface was never revealed: ${JSON.stringify(marks)}`,
    );
    assert.ok(
      marks.visible - marks.host < 500,
      `the surface stayed hidden for ${Math.round(marks.visible - marks.host)} ms`,
    );

    // CopilotKit's renderer, pi-kit's chat card as the frame, the table with its three rows, and no pi-kit component inside the surface.
    assert.equal(await page.locator(HOST).count(), 1);
    assert.equal(await page.locator('pk-a2ui-surface, pk-genui-piece').count(), 0, 'no wrapper component of pi-kit');
    const frame = page.locator(FRAME);
    assert.equal(await frame.count(), 1);
    assert.match(await frame.locator('.bar').innerText(), /Generated UI\s*Rendered from A2UI/);
    assert.ok(await frame.getByText('Failing specs').count(), 'the surface title');
    assert.equal(await page.locator(`${HOST}.surface-pending`).count(), 0);
    await assertFailingSpecs(frame);
    assert.equal(await frame.getByRole('button', { name: 'Rerun all 3' }).count(), 1);
    // The turn attributes the transcript and the graph rely on are on the frame's turn, like on every other piece of the answer.
    const turn = page.locator(`${HOST} pk-turn`);
    assert.ok(await turn.getAttribute('data-turn'), 'data-turn');
    assert.ok(await turn.getAttribute('data-after'), 'data-after');
    assert.deepEqual(app.errors, []);
  });

  it('draws the surface rebuilt from the thread the same way after a reload', async () => {
    const { page } = app;
    await page.reload();
    await observeSurface(page);
    await page.getByLabel('Message to pi').waitFor();
    await page.locator('pk-genui-frame').first().waitFor();
    await page.waitForFunction(() => window.__surface?.visible !== undefined, undefined);
    const marks = await page.evaluate(() => window.__surface);
    assert.ok(
      marks.visible - marks.host < 500,
      `the stored surface stayed hidden for ${Math.round(marks.visible - marks.host)} ms`,
    );
    await assertFailingSpecs(page.locator(FRAME));
  });

  it('sends a click back to pi through CopilotKit, and pi starts on it', async () => {
    const { page } = app;
    const { runs, user } = await clickAndStop(app, page.locator(FRAME).getByRole('button', { name: 'Rerun all 3' }));
    assert.ok(runs >= 1, 'the click started a run');
    assert.match(user, /Rerun all failing specs/);
    assert.match(user, /count: 3/);
  });

  it('runs one row from the original table', async () => {
    const { page } = app;
    // Rerun all can make the model call the tool again, adding another table in a later turn.
    const table = page.locator(FRAME).first().getByRole('table', { name: 'Failing specs' });
    const { runs, user } = await clickAndStop(
      app,
      table.getByRole('row', { name: /export\.spec\.ts:58/ }).getByRole('button', { name: 'Run', exact: true }),
    );
    assert.ok(runs >= 1, 'the click started a run');
    assert.match(user, /Rerun this spec/);
    assert.match(user, /spec: export\.spec\.ts:58/);
  });
});

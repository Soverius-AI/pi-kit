import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Poll } from '../support/index.mjs';

/** Exercise Cloud with a linked desktop and two deterministic ACP processes. */
export class AcpInbox {
  constructor(backend, base, manual) {
    this.backend = backend;
    this.base = base;
    this.manual = manual;
  }

  static executables(base) {
    const executable = join(base, 'fixture-acp');
    const agent = new URL('../../apps/backend/src/agui/testing/fixtures/agent.mjs', import.meta.url);
    writeFileSync(executable, `#!/usr/bin/env node\nimport(${JSON.stringify(agent.href)});\n`, { mode: 0o700 });
    return { PI_KIT_CODEX_ACP_PATH: executable, PI_KIT_CLAUDE_AGENT_ACP_PATH: executable };
  }

  async ask(agentId, project) {
    const cwd = join(this.base, project);
    mkdirSync(cwd);
    const created = await this.backend.send('/threads', 'POST', {
      cwd,
      title: 'Review edit to a.ts',
      harness: { kind: 'acp', agentId },
    });
    assert.equal(created.status, 201);
    const { id } = await created.json();
    await this.backend.trustOnce(cwd);
    const response = await this.backend.send('/copilotkit/agent/pi/run', 'POST', {
      threadId: id,
      runId: randomUUID(),
      messages: [{ id: randomUUID(), role: 'user', content: 'ask' }],
      context: [],
      state: {},
      tools: [],
      forwardedProps: {},
    });
    assert.equal(response.status, 200);
    assert.match(await response.text(), /Allow once/);
    const detail = async () => (await this.backend.request('/threads/' + id)).json();
    const dialog = (await detail()).state.dialog;
    assert(dialog?.id);
    const wire = () =>
      readFileSync(join(cwd, 'wire.log'), 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line));
    return { id, detail, dialog, wire };
  }

  async verify({ owner, relay, request, startManaged, threadId, capture }) {
    const { context, page } = owner;
    const team = await request(context, '/cloud/teams', 'POST', { name: 'Inbox team' }, 201);
    const path = '/cloud/teams/' + team.id;
    const host = await request(context, path + '/remotes', 'POST', { name: 'Linked desktop' }, 201);
    await startManaged(host);
    await Poll.until('the linked desktop and its team policy', async () => {
      const computer = (await request(context, path)).remotes.find((item) => item.id === host.id);
      const settings = await (await this.backend.request('/settings')).json();
      return computer?.connected && settings['pi-kit.cloudHostPolicy']?.sync === 'current';
    });

    // Keep an unrelated Pi thread selected. Both edits deliberately have the same title and choices.
    const renamed = await this.backend.send('/threads/' + threadId, 'PATCH', { title: 'Cloud Inbox test' });
    assert.equal(renamed.status, 200);
    const first = await this.ask('codex', 'frontend');
    const second = await this.ask('claude-code', 'backend');
    // The native app and the push relay consume this feed even when the workbench is closed.
    const mobileWaiting = async (...pending) => {
      await Poll.until('the pending approvals in the mobile notification feed', async () => {
        const remote = (await request(context, '/cloud')).remotes.find((item) => item.id === host.id);
        if (!remote?.connected || !remote.canControl) return false;
        return [first, second].every((agent) => {
          const thread = remote.waiting.find((item) => item.id === agent.id);
          return pending.includes(agent)
            ? thread?.attentionId === createHash('sha256').update(agent.dialog.id).digest('hex')
            : !thread;
        });
      });
    };
    await mobileWaiting(first, second);
    await page.goto(relay + '/workbench/' + host.id + '?thread=' + threadId);
    await page.getByTestId('open-inbox').click();
    const inbox = page.getByTestId('thread-inbox');
    const row = (agent) => inbox.locator(`[data-thread="${agent.id}"]`);
    for (const [agent, project, name] of [
      [first, 'frontend', 'Codex'],
      [second, 'backend', 'Claude Code'],
    ]) {
      await row(agent).getByText(project, { exact: true }).waitFor();
      await row(agent).getByText(name, { exact: true }).waitFor();
    }
    await capture(page, 'cloud-acp-inbox', inbox);
    if (this.manual) {
      console.info('Two fixture agents are waiting in the Cloud Inbox. Close the test window to stop the stack.');
      await new Promise((resolve) => page.once('close', resolve));
      return;
    }

    const answer = async (agent, label, optionId) => {
      const [reply] = await Promise.all([
        page.waitForResponse(
          (response) =>
            response.url().endsWith('/workbench/' + host.id + '/api/copilotkit/agent/pi/run') &&
            response.request().method() === 'POST',
        ),
        row(agent).getByRole('button', { name: label, exact: true }).click(),
      ]);
      assert.equal(reply.status(), 200);
      const sent = reply.request().postDataJSON();
      assert.equal(sent.threadId, agent.id);
      assert.deepEqual(sent.resume, [{ interruptId: agent.dialog.id, status: 'resolved', payload: { value: label } }]);
      const events = await reply.text();
      assert.doesNotMatch(events, /RUN_ERROR/);
      assert.match(events, /RUN_FINISHED/);
      await row(agent).locator('[data-kind="unread"]').waitFor();
      await row(agent).locator('.choices').waitFor({ state: 'hidden' });
      assert.equal((await agent.detail()).waiting, false);
      assert(await inbox.isVisible());
      const wire = agent.wire();
      assert.equal(wire.filter((item) => item.method === 'session/new').length, 1);
      assert.equal(wire.filter((item) => item.method === 'session/prompt').length, 1);
      assert.deepEqual(
        wire.filter((item) => item.id === 900).map((item) => item.result.outcome),
        [{ outcome: 'selected', optionId }],
      );
    };
    const desktop = page.viewportSize();
    // Resize a single live dialog from cover to inner display, split view and back.
    for (const [width, height, columns] of [
      [320, 568, 1],
      [382, 580, 1],
      [951, 585, 2],
      [669, 867, 2],
      [385, 571, 1],
      [594, 368, 2],
      [390, 844, 1],
    ]) {
      await page.setViewportSize({ width, height });
      await row(first).getByRole('button', { name: 'Allow once', exact: true }).waitFor();
      const cards = await Promise.all([row(first).boundingBox(), row(second).boundingBox()]);
      assert.equal(new Set(cards.map((card) => card.x)).size, columns, `Inbox columns at ${width}px`);
      if (columns === 2) assert.equal(cards[0].y, cards[1].y);
      await capture(page, 'cloud-acp-inbox-' + width, inbox);
      const fits = await inbox.evaluate((dialog) =>
        [dialog, ...dialog.querySelectorAll('.filters, .rows, article, .choices button')].every(
          (element) => element.scrollWidth <= element.clientWidth + 1,
        ),
      );
      assert(fits, `Inbox fits the ${width}px viewport`);
      for (const button of await inbox.locator('.choices button').all()) {
        const bounds = await button.boundingBox();
        assert(bounds && bounds.height >= 44 && bounds.x >= 0 && bounds.x + bounds.width <= width);
      }
    }
    await capture(page, 'cloud-acp-inbox-mobile', inbox);
    await answer(first, 'Allow once', 'ok:17');
    await mobileWaiting(second);
    if (desktop) await page.setViewportSize(desktop);
    assert.equal((await second.detail()).state.dialog.id, second.dialog.id);
    assert(!second.wire().some((item) => item.id === 900));
    await page.reload();
    await page.getByTestId('open-inbox').click();
    await row(second).getByRole('button', { name: 'Deny once' }).waitFor();
    assert.equal(await row(first).locator('.choices').count(), 0);
    await answer(second, 'Deny once', 'deny:8');
    await mobileWaiting();
    await capture(page, 'cloud-acp-answered', inbox);
    console.info('Verified Cloud Inbox approval and denial on separate live ACP threads, one answer per agent.');
  }
}

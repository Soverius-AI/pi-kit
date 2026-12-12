import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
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
    const agent = new URL('../../apps/backend/src/agui/fixtures/agent.mjs', import.meta.url);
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
    assert.match(await response.text(), /allow once/);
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
    await page.goto(relay + '/workbench/' + host.id + '?thread=' + threadId);
    await page.getByTestId('open-inbox').click();
    const inbox = page.getByTestId('thread-inbox');
    const row = (agent) => inbox.locator(`[data-thread="${agent.id}"]`);
    await row(first).getByText('frontend · Codex').waitFor();
    await row(second).getByText('backend · Claude Code').waitFor();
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
    await answer(first, 'Once (allow once)', 'ok:17');
    assert.equal((await second.detail()).state.dialog.id, second.dialog.id);
    assert(!second.wire().some((item) => item.id === 900));
    await page.reload();
    await page.getByTestId('open-inbox').click();
    await row(second).getByRole('button', { name: 'Once (reject once)' }).waitFor();
    assert.equal(await row(first).locator('.choices').count(), 0);
    await answer(second, 'Once (reject once)', 'deny:8');
    await capture(page, 'cloud-acp-answered', inbox);
    console.info('Verified Cloud Inbox approval and denial on separate live ACP threads, one answer per agent.');
  }
}

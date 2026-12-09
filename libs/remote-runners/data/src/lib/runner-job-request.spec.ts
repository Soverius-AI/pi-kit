import { RunnerJobRequest, type RunnerJobDraft } from './runner-job-request';

describe('RunnerJobRequest', () => {
  const draft: RunnerJobDraft = {
    groupId: '11111111-1111-4111-8111-111111111111',
    repository: 'https://git.example.com/acme/app',
    commit: 'a'.repeat(40),
    branch: 'main',
    labels: ['lab'],
    title: 'Fix the build',
    instruction: 'Make the build pass.',
  };

  it('sends a job that is tried again under the request it was first sent with', () => {
    const request = new RunnerJobRequest();

    const first = request.input(draft);
    const again = request.input({ ...draft });

    expect(first.requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(again.requestId).toBe(first.requestId);
    expect(again).toEqual({ ...draft, requestId: first.requestId });
  });

  it('gives a job that was changed after a failed attempt a request of its own', () => {
    const request = new RunnerJobRequest();
    const first = request.input(draft);

    const changed = request.input({ ...draft, title: 'Fix the build properly' });

    expect(changed.requestId).not.toBe(first.requestId);
    expect(request.input({ ...draft, title: 'Fix the build properly' }).requestId).toBe(changed.requestId);
    expect(request.input(draft).requestId).not.toBe(first.requestId);
  });

  it('starts a new request for the same job once the one before was queued or left', () => {
    const request = new RunnerJobRequest();
    const first = request.input(draft);

    request.forget();

    expect(request.input(draft).requestId).not.toBe(first.requestId);
  });

  it('accepts a job without a request id and nothing the relay would refuse', () => {
    expect(RunnerJobRequest.draft.safeParse(draft).success).toBe(true);
    expect(RunnerJobRequest.draft.safeParse({ ...draft, commit: 'abc' }).success).toBe(false);
    expect(RunnerJobRequest.draft.safeParse({ ...draft, requestId: draft.groupId }).success).toBe(false);
  });
});

import {
  REMOTE_ATTACHMENT_BYTES,
  REMOTE_ATTACHMENT_COUNT,
  type RemoteBranches,
  type RemoteCommandResult,
} from '@pi-kit/remote-protocol';
import { WorkspaceBackend } from './workspace-backend.testing';
import { WorkspacePolicy } from './workspace-state';

describe('withWorkspaceDrafts', () => {
  const { desktop, online, transcript, image } = WorkspaceBackend;
  const limit = { key: 'cloud.workspace.attachments.limit' };
  const owner = 'https://cloud.test\nalice';
  const branches: RemoteBranches = [
    { id: 'entry-1', turn: 1, index: 0, count: 1 },
    { id: 'entry-2', turn: 2, index: 0, count: 1 },
  ];
  let backend: WorkspaceBackend;

  const openThread = async () => {
    await backend.follow();
    await backend.open('thread-1');
  };
  const openBranchChat = async (...events: { type: 'run'; running: boolean }[]) => {
    backend.reply('branches', () => ({ status: 'branches', branches }));
    await backend.follow(desktop);
    const chat = await backend.open('thread-1');
    chat.send({ type: 'snapshot', transcript: transcript() }, ...events);
    await WorkspaceBackend.settle();
  };

  beforeEach(() => {
    backend = new WorkspaceBackend();
  });

  afterEach(() => backend.dispose());

  it('keeps a draft per host and thread across thread switches and disconnects', async () => {
    await openThread();
    backend.store.updateDraft('first');
    await backend.open('thread-2');
    expect(backend.store.draft()).toBe('');
    backend.store.updateDraft('second');
    await backend.open('thread-1');
    expect(backend.store.draft()).toBe('first');

    backend.store.disconnect();
    expect(backend.store.draft()).toBe('');
    await backend.follow(online, 'host-2');
    await backend.open('thread-1');
    expect(backend.store.draft()).toBe('');

    await backend.follow();
    await backend.open('thread-2');
    expect(backend.store.draft()).toBe('second');
    backend.store.updateDraft('');
    await backend.open('thread-1');
    await backend.open('thread-2');
    expect(backend.store.draft()).toBe('');
  });

  it('takes no draft without a thread', async () => {
    await backend.follow();
    backend.store.updateDraft('lost');
    backend.store.addImages([image('a')]);
    expect(backend.store.draft()).toBe('');
    expect(backend.store.images()).toEqual([]);
    expect(backend.store.captureDraft()()).toBe(false);
  });

  it('forgets drafts, images and branch drafts on reset', async () => {
    await openBranchChat();
    backend.store.beginBranch('entry-2', 'again');
    backend.store.addImages([image('a')]);

    backend.store.reset();
    expect(backend.store.host()).toBe('');
    await backend.follow(desktop);
    await backend.open('thread-1');
    expect(backend.store.draft()).toBe('');
    expect(backend.store.images()).toEqual([]);
    expect(backend.store.branchDraft()).toBeNull();
  });

  it('returns suspended text drafts to the owner they were held for', async () => {
    await openThread();
    backend.store.updateDraft('held');
    backend.store.addImages([image('a')]);

    backend.store.suspend(owner);
    expect(backend.store.host()).toBe('');
    expect(backend.store.thread()).toBe('');
    await openThread();
    expect(backend.store.draft()).toBe('');
    expect(backend.store.images()).toEqual([]);

    backend.store.resume(owner);
    expect(backend.store.draft()).toBe('held');
    await backend.open('thread-2');
    await backend.open('thread-1');
    expect(backend.store.draft()).toBe('held');
    expect(backend.store.images()).toEqual([]);
  });

  it.each([
    { event: 'another owner resumes', invalidate: () => backend.store.resume('https://cloud.test\nbob') },
    { event: 'the workspace resets', invalidate: () => backend.store.reset() },
  ])('drops suspended drafts when $event', async ({ invalidate }) => {
    await openThread();
    backend.store.updateDraft('held');
    backend.store.suspend(owner);
    invalidate();
    backend.store.resume(owner);
    await openThread();
    expect(backend.store.draft()).toBe('');
  });

  it('limits the number of images', async () => {
    await openThread();
    const images = Array.from({ length: REMOTE_ATTACHMENT_COUNT }, (_, index) => image(`image-${index}`));

    backend.store.addImages(images);
    expect(backend.store.images()).toEqual(images);
    expect(backend.store.attachmentError()).toBeNull();

    backend.store.addImages([image('one-more')]);
    expect(backend.store.images()).toEqual(images);
    expect(backend.store.attachmentError()).toEqual(limit);

    backend.store.removeImage('image-0');
    expect(backend.store.images()).toEqual(images.slice(1));
    expect(backend.store.attachmentError()).toBeNull();
    backend.store.addImages([image('one-more')]);
    expect(backend.store.images()).toHaveLength(REMOTE_ATTACHMENT_COUNT);
  });

  it('limits the bytes of all images together', async () => {
    await openThread();

    backend.store.addImages([image('a', REMOTE_ATTACHMENT_BYTES - 1), image('b', 1)]);
    expect(backend.store.images()).toHaveLength(2);
    backend.store.addImages([image('c', 1)]);
    expect(backend.store.images()).toHaveLength(2);
    expect(backend.store.attachmentError()).toEqual(limit);

    backend.store.attachmentProblem({ text: 'Not an image.' });
    expect(backend.store.attachmentError()).toEqual({ text: 'Not an image.' });
  });

  it('keeps images for the most recent threads only', async () => {
    await backend.follow();
    for (let thread = 0; thread <= WorkspacePolicy.imageThreads; thread++) {
      await backend.open(`thread-${thread}`);
      backend.store.addImages([image(`image-${thread}`)]);
    }

    await backend.open('thread-1');
    expect(backend.store.images()).toEqual([image('image-1')]);
    await backend.open('thread-0');
    expect(backend.store.images()).toEqual([]);
  });

  it('keeps the composer as it is while a command is pending', async () => {
    let finish: (result: RemoteCommandResult) => void = () => undefined;
    backend.reply('prompt', () => new Promise<RemoteCommandResult>((resolve) => (finish = resolve)));
    await openBranchChat();
    backend.store.updateDraft('hello');
    backend.store.addImages([image('a')]);

    const sending = backend.store.sendPrompt();
    backend.store.addImages([image('b')]);
    backend.store.removeImage('a');
    backend.store.beginBranch('entry-2', 'again');
    expect(backend.store.images()).toEqual([image('a')]);
    expect(backend.store.branchDraft()).toBeNull();
    expect(backend.store.draft()).toBe('hello');

    finish({ status: 'accepted' });
    await sending;
    expect(backend.store.images()).toEqual([]);
  });

  it('drafts a branch from a known turn with its text and images', async () => {
    await openBranchChat();

    backend.store.beginBranch('missing', 'ignored');
    expect(backend.store.branchDraft()).toBeNull();
    expect(backend.store.draft()).toBe('');

    backend.store.beginBranch('entry-2', 'again', [{ mimeType: 'image/png', data: 'AAAAAAAA' }]);
    expect(backend.store.branchDraft()).toEqual({ id: 'entry-2', turn: 2 });
    expect(backend.store.draft()).toBe('again');
    expect(backend.store.images()).toMatchObject([{ mimeType: 'image/png', data: 'AAAAAAAA', name: '', bytes: 6 }]);

    await backend.open('thread-2');
    expect(backend.store.branchDraft()).toBeNull();
    await backend.open('thread-1');
    expect(backend.store.branchDraft()).toEqual({ id: 'entry-2', turn: 2 });
    expect(backend.store.images()).toHaveLength(1);

    backend.store.cancelBranch();
    expect(backend.store.branchDraft()).toBeNull();
    await backend.open('thread-2');
    await backend.open('thread-1');
    expect(backend.store.branchDraft()).toBeNull();
  });

  it('drafts no branch while the session runs', async () => {
    await openBranchChat({ type: 'run', running: true });

    backend.store.beginBranch('entry-2', 'again');
    expect(backend.store.branchDraft()).toBeNull();
  });

  it('tells whether a captured draft still belongs to the open thread', async () => {
    await openThread();
    const current = backend.store.captureDraft();
    expect(current()).toBe(true);

    await backend.open('thread-2');
    expect(current()).toBe(false);
    await backend.open('thread-1');
    expect(current()).toBe(false);
    expect(backend.store.captureDraft()()).toBe(true);
  });
});

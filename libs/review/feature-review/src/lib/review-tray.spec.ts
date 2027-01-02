import { TestBed } from '@angular/core/testing';
import { changesComments, changesFile, changesPutComments, provideMockApi } from '@pi-kit/api';
import { ChatStore } from '@pi-kit/chat/api';
import type { ReviewComment } from '@pi-kit/protocol';
import { ChangesStore } from '@pi-kit/review/data';
import { fakeThreads, flushEffects, thread } from '@pi-kit/testing';
import { ThreadsStore } from '@pi-kit/threads/api';
import { ReviewTray } from './review-tray';

const comment = (id: string, file: string, line: number): ReviewComment => ({
  id,
  file,
  line,
  side: 'new',
  snippet: '',
  text: `note ${id}`,
});

describe('ReviewTray', () => {
  afterEach(() => vi.useRealTimers());

  async function render(saved: ReviewComment[], running = false) {
    vi.useFakeTimers();
    const send = vi.fn();
    TestBed.configureTestingModule({
      providers: [
        {
          provide: ChatStore,
          useValue: { threadId: () => 't1', running: () => running, localAgentThread: () => undefined, send },
        },
        { provide: ThreadsStore, useValue: fakeThreads({ selected: thread('t1') }) },
        ...provideMockApi([
          [changesComments, async () => saved, () => []],
          [changesPutComments, async () => undefined, () => []],
          [changesFile, async () => ({ path: 'src/app.ts' }), () => []],
        ]),
      ],
    });
    const fixture = TestBed.createComponent(ReviewTray);
    await flushEffects();
    fixture.detectChanges();
    return { el: fixture.nativeElement as HTMLElement, fixture, send };
  }

  it('orders the comments, opens their file and sends the batch to chat', async () => {
    const saved = [comment('a', 'src/app.ts', 12), comment('b', 'README.md', 3), comment('c', 'src/app.ts', 7)];
    const { el, fixture, send } = await render(saved);
    expect(el.querySelector<HTMLElement>('.pk-measure')?.style.getPropertyValue('--pk-measure')).toBe('100%');
    expect(el.textContent).toContain('3 comments pending');
    expect(el.textContent).toContain('on 2 files');
    const chips = Array.from(el.querySelectorAll<HTMLButtonElement>('.chip'));
    expect(chips.map((c) => c.textContent?.trim())).toEqual(['README.md:3', 'app.ts:7', 'app.ts:12']);
    chips[1].click();
    expect(TestBed.inject(ChangesStore).selectedId()).toBe('src/app.ts');
    const submit = el.querySelector<HTMLButtonElement>('.btn-primary')!;
    expect(submit.textContent?.trim()).toBe('Send 3 comments to pi');
    submit.click();
    await flushEffects();
    expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ review: [saved[1], saved[2], saved[0]] }));
    fixture.detectChanges();
    expect(el.querySelectorAll('button:disabled')).toHaveLength(2);
  });

  it('allows discard but blocks sending while running', async () => {
    const { el, fixture, send } = await render([comment('a', 'a.ts', 1)], true);
    expect(el.textContent).toContain('pi is running. Send once it has finished.');
    expect(el.querySelector<HTMLButtonElement>('.btn-primary')?.disabled).toBe(true);
    el.querySelector<HTMLButtonElement>('.btn-ghost')!.click();
    fixture.detectChanges();
    expect(el.textContent).toContain('No comments yet');
    expect(send).not.toHaveBeenCalled();
  });
});

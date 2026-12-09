import { TestBed, type ComponentFixture } from '@angular/core/testing';
import type { LocalInstalledModel } from '@pi-kit/remote-workspace/data';
import { LocalModelsInstalled } from './local-models-installed';

describe('LocalModelsInstalled', () => {
  const model: LocalInstalledModel = {
    id: 'qwen-coder',
    file: 'qwen2.5-coder-7b-q4.gguf',
    bytes: 5 * 1024 ** 3,
    registered: true,
  };
  let fixture: ComponentFixture<LocalModelsInstalled>;
  let element: HTMLElement;
  const removed: LocalInstalledModel[] = [];

  const button = (name: string): HTMLButtonElement | undefined =>
    [...element.querySelectorAll<HTMLButtonElement>('button')].find(
      (item) => item.textContent?.trim() === name || item.getAttribute('aria-label') === name,
    );
  const set = async (inputs: Record<string, unknown>): Promise<void> => {
    for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
    await fixture.whenStable();
  };

  beforeEach(async () => {
    removed.length = 0;
    Object.assign(HTMLDialogElement.prototype, {
      showModal(this: HTMLDialogElement): void {
        this.setAttribute('open', '');
      },
      close(this: HTMLDialogElement): void {
        this.removeAttribute('open');
      },
    });
    fixture = TestBed.createComponent(LocalModelsInstalled);
    fixture.componentInstance.removeRequested.subscribe((item) => removed.push(item));
    element = fixture.nativeElement;
    await set({ models: [model] });
  });

  it('asks before it deletes a model file, and names the file and what is freed', async () => {
    const trigger = button('Delete the model file qwen2.5-coder-7b-q4.gguf');
    expect(trigger?.classList.contains('pk-remove-trigger')).toBe(true);

    trigger?.click();
    await fixture.whenStable();
    const dialog = element.querySelector('dialog');
    expect(dialog?.querySelector('h2')?.textContent?.trim()).toBe('Delete model file');
    expect(dialog?.textContent).toContain('qwen2.5-coder-7b-q4.gguf is deleted from this computer');
    expect(dialog?.textContent).toContain('5.0 GiB');
    expect(removed).toEqual([]);

    button('Cancel')?.click();
    await fixture.whenStable();
    expect(element.querySelector('dialog')).toBeNull();
    expect(removed).toEqual([]);
  });

  it('stays open while the computer deletes, shows why it failed, and closes when the file is gone', async () => {
    button('Delete the model file qwen2.5-coder-7b-q4.gguf')?.click();
    await fixture.whenStable();
    button('Delete file')?.click();
    await fixture.whenStable();
    expect(removed).toEqual([model]);

    await set({ working: true });
    expect(button('Deleting…')?.matches(':disabled')).toBe(true);
    expect(button('Cancel')?.matches(':disabled')).toBe(true);

    await set({ working: false, problem: 'The computer is unavailable.' });
    expect(element.querySelector('dialog [role="alert"]')?.textContent?.trim()).toBe('The computer is unavailable.');
    expect(element.querySelector('dialog')).not.toBeNull();

    await set({ models: [], problem: '' });
    expect(element.querySelector('dialog')).toBeNull();
  });
});

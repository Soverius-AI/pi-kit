import { TestBed } from '@angular/core/testing';
import type { WorkspaceLocalRuntime } from '@pi-kit/remote-protocol';
import { LocalModelEngines } from './local-model-engines';

describe('LocalModelEngines', () => {
  const status: WorkspaceLocalRuntime = {
    kind: 'localRuntime',
    engine: { llamaSwap: true, llamaServer: false },
    unsupported: {},
    managed: { state: 'stopped', listen: '127.0.0.1:8080', canStart: true },
  };

  async function mount(inputs: { status: WorkspaceLocalRuntime | null; working?: boolean; refreshing?: boolean }) {
    TestBed.resetTestingModule();
    const fixture = TestBed.createComponent(LocalModelEngines);
    for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
    await fixture.whenStable();
    const element: HTMLElement = fixture.nativeElement;
    const button = (name: string) =>
      [...element.querySelectorAll<HTMLButtonElement>('button')].find((item) => item.textContent?.trim() === name);
    return { fixture, button };
  }

  it('keeps Check again usable while a job the page last saw as running blocks the other actions', async () => {
    const { fixture, button } = await mount({ status, working: true });
    const refreshed = vi.fn();
    fixture.componentInstance.refreshRequested.subscribe(refreshed);
    expect(button('Set up llama.cpp')?.disabled).toBe(true);
    expect(button('Check again')?.disabled).toBe(false);
    button('Check again')?.click();
    expect(refreshed).toHaveBeenCalledTimes(1);
  });

  it('offers Check again when the status could not be read at all', async () => {
    const { button } = await mount({ status: null });
    expect(button('Check again')?.disabled).toBe(false);
  });

  it('asks to install the tools the computer lacks', async () => {
    const { fixture, button } = await mount({ status });
    const installed = vi.fn();
    fixture.componentInstance.installRequested.subscribe(installed);
    button('Set up llama.cpp')?.click();
    expect(installed).toHaveBeenCalledWith(['llama.cpp']);
  });
});

import { TestBed } from '@angular/core/testing';
import { LocalModelServer } from './local-model-server';

describe('LocalModelServer', () => {
  const host = '33333333-3333-4333-8333-333333333333';
  let answer = (): void => undefined;

  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      () =>
        new Promise<Response>((resolve) => {
          answer = () =>
            resolve(
              Response.json({
                kind: 'localServerTest',
                ok: true,
                baseUrl: 'http://127.0.0.1:8080/v1',
                models: ['qwen'],
              }),
            );
        }),
    );
    TestBed.resetTestingModule();
  });
  afterEach(() => vi.unstubAllGlobals());

  it('locks the address and the presets while the computer tests it and shows the result afterwards', async () => {
    const fixture = TestBed.createComponent(LocalModelServer);
    fixture.componentRef.setInput('host', host);
    await fixture.whenStable();
    const element: HTMLElement = fixture.nativeElement;
    const field = element.querySelector<HTMLInputElement>('input[name="address"]');
    const presets = () => [...element.querySelectorAll<HTMLButtonElement>('[role="group"] button')];
    if (!field) throw new Error('The address field is missing.');
    field.value = 'http://127.0.0.1:8080/v1';
    field.dispatchEvent(new Event('input'));
    element.querySelector('form')?.dispatchEvent(new Event('submit', { cancelable: true }));
    fixture.detectChanges();
    expect(field.readOnly).toBe(true);
    expect(presets().every((preset) => preset.disabled)).toBe(true);

    answer();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(element.textContent).toContain('qwen');
    });
    expect(field.readOnly).toBe(false);
    expect(presets().every((preset) => !preset.disabled)).toBe(true);
  });
});

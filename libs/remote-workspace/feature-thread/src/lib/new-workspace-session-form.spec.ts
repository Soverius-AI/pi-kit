import { TestBed } from '@angular/core/testing';
import { NewWorkspaceSessionForm } from './new-workspace-session-form';

describe('NewWorkspaceSessionForm', () => {
  const host = '33333333-3333-4333-8333-333333333333';
  const receipt = { thread: '44444444-4444-4444-8444-444444444444' };
  let sessions: Record<string, unknown>[];
  let issues: string[];

  beforeEach(() => {
    sessions = [];
    issues = [];
    vi.stubGlobal('fetch', async (url: string, options: RequestInit = {}) => {
      const body = options.body ? JSON.parse(String(options.body)) : {};
      if (url.endsWith('/check')) return Response.json({ model: 'team/model', issues });
      if (url.endsWith('/sessions')) {
        sessions.push(body);
        return Response.json({ ...receipt, title: body.title });
      }
      return new Response(null, { status: 404 });
    });
  });

  afterEach(() => vi.unstubAllGlobals());

  async function mount(options: { projects: string[]; embedded?: boolean }) {
    TestBed.resetTestingModule();
    const fixture = TestBed.createComponent(NewWorkspaceSessionForm);
    fixture.componentRef.setInput('host', host);
    fixture.componentRef.setInput('hostName', 'Build server');
    fixture.componentRef.setInput('projects', options.projects);
    fixture.componentRef.setInput('embedded', options.embedded ?? false);
    await fixture.whenStable();
    await vi.waitFor(() => expect(fixture.componentInstance.busy()).toBe(false));
    await fixture.whenStable();
    const element: HTMLElement = fixture.nativeElement;
    const submit = async () => {
      element.querySelector('form')?.dispatchEvent(new Event('submit', { cancelable: true }));
      await vi.waitFor(() => expect(fixture.componentInstance.busy()).toBe(false));
      await fixture.whenStable();
    };
    return { element, fixture, submit };
  }

  it('shows the only approved project as text and a single Start chat action inside the wizard', async () => {
    const { element } = await mount({ projects: ['approved'], embedded: true });
    expect(element.querySelector('[data-testid="session-project"]')?.textContent).toContain('approved');
    expect(element.querySelector('select')).toBeNull();
    expect(element.querySelector('[data-testid="session-ready"]')).not.toBeNull();
    expect(element.querySelector('[data-testid="session-ready"]')?.textContent).not.toContain('team/model');
    const primary = element.querySelectorAll('button.btn-primary');
    expect(primary.length).toBe(1);
    expect(primary[0].getAttribute('data-testid')).toBe('session-start');
    expect((primary[0] as HTMLButtonElement).disabled).toBe(false);
  });

  it('keeps the project picker when several folders are approved', async () => {
    const { element } = await mount({ projects: ['one', 'two'], embedded: true });
    expect(element.querySelector('[data-testid="session-project"]')).toBeNull();
    expect(element.querySelectorAll('select option').length).toBe(2);
  });

  it('tucks the optional title away without autofocus and starts with the default title when left blank', async () => {
    const { element, fixture, submit } = await mount({ projects: ['approved'], embedded: true });
    const created = vi.fn();
    fixture.componentInstance.created.subscribe(created);
    const name = element.querySelector<HTMLDetailsElement>('details[data-testid="session-name"]');
    expect(name?.open).toBe(false);
    const input = name?.querySelector('input[name="title"]');
    expect(input?.hasAttribute('required')).toBe(false);
    expect(input?.hasAttribute('autofocus')).toBe(false);
    expect(document.activeElement).not.toBe(input);
    await submit();
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({ project: 'approved', title: 'First chat' });
    expect(typeof sessions[0]['operationId']).toBe('string');
    expect(created).toHaveBeenCalledTimes(1);
  });

  it('uses a typed title instead of the default and reuses the operation id on retry', async () => {
    const { element, submit } = await mount({ projects: ['approved'], embedded: true });
    const input = element.querySelector<HTMLInputElement>('input[name="title"]')!;
    input.value = '  Fix the build  ';
    await submit();
    await submit();
    expect(sessions.map((s) => s['title'])).toEqual(['Fix the build', 'Fix the build']);
    expect(sessions[0]['operationId']).toBe(sessions[1]['operationId']);
  });

  it('keeps the required title and the model summary outside the wizard', async () => {
    const { element, submit } = await mount({ projects: ['approved'] });
    expect(element.querySelector('details')).toBeNull();
    expect(element.querySelector('input[name="title"]')?.hasAttribute('required')).toBe(true);
    expect(element.querySelector('select')).not.toBeNull();
    expect(element.querySelector('[role="status"]')?.textContent).toContain('team/model');
    await submit();
    expect(sessions).toHaveLength(0);
  });

  it('keeps the setup problems and the recheck action when the check fails', async () => {
    issues = ['No model configured'];
    const { element } = await mount({ projects: ['approved'], embedded: true });
    expect(element.querySelector('[data-testid="session-ready"]')).toBeNull();
    expect(element.textContent).toContain('No model configured');
    expect(element.querySelector<HTMLButtonElement>('[data-testid="session-start"]')?.disabled).toBe(true);
    const buttons = [...element.querySelectorAll('button')].map((b) => b.textContent?.trim());
    expect(buttons).toContain('Check again');
  });
});

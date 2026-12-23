import type { Meta, StoryObj } from '@storybook/angular-vite';

export default { title: 'Controls/Forms' } satisfies Meta;

export const Select: StoryObj = {
  args: { disabled: false },
  render: (args) => ({
    props: args,
    template: `
      <div class="grid gap-3 max-w-xs">
        <select class="select w-full" dir="ltr" aria-label="Provider" [disabled]="disabled">
          <option>Choose a provider</option>
          <option>OpenAI</option>
        </select>
        <select class="select w-full" dir="rtl" lang="he" aria-label="ספק" [disabled]="disabled">
          <option>בחירת ספק</option>
          <option>OpenAI</option>
        </select>
        <select class="select select-sm w-full" aria-label="Model" [disabled]="disabled">
          <option>Local coding model with an extended context window</option>
          <option>Default model</option>
        </select>
        <select class="select select-xs w-fit" aria-label="Route" [disabled]="disabled">
          <option>Lead</option>
          <option>Just post</option>
        </select>
      </div>`,
  }),
};

export const ProjectScript: StoryObj = {
  args: { name: 'Install dependencies', command: 'pnpm install', disabled: false },
  argTypes: { name: { control: 'text' }, command: { control: 'text' }, disabled: { control: 'boolean' } },
  render: (args) => ({
    props: { ...args, saved: false },
    template: `
      <form class="pk-form" (submit)="$event.preventDefault(); saved = true" (input)="saved = false" (reset)="saved = false">
        <label for="name">Name</label>
        <input id="name" class="input input-sm" [defaultValue]="name" [disabled]="disabled" required />
        <label for="command">Command</label>
        <input id="command" class="input input-sm mono" [defaultValue]="command" [disabled]="disabled" required />
        <label for="files">Files to copy</label>
        <textarea id="files" class="textarea textarea-sm mono" rows="3" placeholder=".env.local" [disabled]="disabled"></textarea>
        <p class="hint muted text-xs">Enter one file path per line.</p>
        <div class="actions">
          <output class="mr-auto text-sm">{{saved ? 'Draft saved in this preview' : ''}}</output>
          <button type="reset" class="btn btn-ghost btn-sm" [disabled]="disabled">Reset</button>
          <button type="submit" class="btn btn-sm btn-primary" [disabled]="disabled">Save draft</button>
        </div>
      </form>`,
  }),
};

export const Preferences: StoryObj = {
  tags: ['full-page'],
  render: () => ({
    template: `
      <section class="pk-group">
        <header><h4>New threads</h4></header>
        <div class="row">
          <div class="lbl"><label for="location">Start in</label><p class="hint">Choose where new threads run.</p></div>
          <div class="ctl ctl-w">
            <select id="location" class="select select-sm"><option>Local</option><option>Worktree</option><option>Ask each time</option></select>
          </div>
        </div>
        <div class="row">
          <label class="lbl" for="carry">Carry uncommitted changes</label>
          <div class="ctl ctl-w"><input id="carry" type="checkbox" class="toggle toggle-sm" checked /></div>
        </div>
        <div class="row">
          <label class="lbl" for="branch">Branch prefix</label>
          <div class="ctl ctl-w"><input id="branch" class="input input-sm mono" value="feature/" /></div>
        </div>
      </section>`,
  }),
};

export const Disabled: StoryObj = { ...ProjectScript, args: { ...ProjectScript.args, disabled: true } };

export const Validation: StoryObj = {
  tags: ['full-page'],
  render: () => ({
    props: { name: '' },
    template: `
      <form class="pk-form" (submit)="$event.preventDefault()">
        <label for="project-name">Project name</label>
        <input id="project-name" #field class="input input-sm" required [class.input-error]="!name"
          [attr.aria-invalid]="!name" aria-describedby="name-feedback" (input)="name = field.value.trim()" />
        <p id="name-feedback" class="hint t-xs" [class.text-error]="!name" role="status">
          {{name ? 'Project name · ' + name : 'Enter a project name.'}}
        </p>
      </form>`,
  }),
};

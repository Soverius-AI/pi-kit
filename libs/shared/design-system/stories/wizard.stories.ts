import type { Meta, StoryObj } from '@storybook/angular-vite';
import { PkChoice, PkIcon, PkLogo, PkWizard, PkWizardFrame, type PkWizardStep } from '../src';

const steps = (current: number): PkWizardStep[] =>
  ['Project', 'Review'].map((title, i) => ({
    title,
    id: String(i),
    sub: i === 0 ? 'Choose a folder' : 'Confirm your choice',
    state: i === current ? 'now' : i < current ? 'done' : 'todo',
    reachable: i < current,
  }));

export default {
  title: 'Workflows/Wizard',
  tags: ['full-page'],
  component: PkWizard,
  render: (_, { parameters }) => ({
    moduleMetadata: { imports: [PkChoice, PkIcon, PkLogo, PkWizardFrame] },
    props: {
      stepsFor: steps,
      compact: parameters['compactProgress'],
      step: 0,
      closed: false,
      project: 'pi-kit',
      projects: ['pi-kit', 'Documentation', 'Website'],
    },
    template: `
      @if(!closed) {
        <div class="story-full h-dvh">
          <pk-wizard [steps]="stepsFor(step)" stepsLabel="Project setup" doneLabel="Complete" closeLabel="Close"
            [progressLabel]="compact ? 'Step ' + (step + 1) + ' of 2 · ' + stepsFor(step)[step].title : ''"
            (stepSelected)="step = +$event" (closed)="closed = true">
            <pk-logo brand tone="gold" [wordmark]="true" [size]="30"/>
            <p rail class="muted text-xs" [hidden]="compact">Step {{step + 1}} of 2</p>
            @if (step===0) {
              <pk-wizard-step heading="Choose a project" lead="Select the folder for your new thread.">
                <div class="pk-wizard-choices" role="group" aria-label="Projects">
                  <button pkChoice indicator="check" class="pk-wizard-choice" [pressed]="project === projects[0]" (click)="project = projects[0]">
                    <ng-container tile><pk-icon name="folder" size="20" /></ng-container>
                    <ng-container t>{{projects[0]}}</ng-container>
                    <ng-container d>Current workspace</ng-container>
                  </button>
                  <div class="pk-wizard-ways">
                    @for(name of projects.slice(1); track name) {
                      <button pkChoice indicator="check" class="pk-wizard-way" [pressed]="project === name" (click)="project = name">
                        <ng-container tile><pk-icon name="folder" size="18" /></ng-container>
                        <ng-container t>{{name}}</ng-container>
                        <ng-container d>Project guides</ng-container>
                      </button>
                    }
                    <details>
                      <summary>Advanced</summary>
                      <p>Folders outside the workspace.</p>
                      <div role="group" aria-label="Advanced">
                        <button pkChoice indicator="check" class="pk-wizard-way" [pressed]="project === 'Scratch'" (click)="project = 'Scratch'">
                          <ng-container tile><pk-icon name="folder-plus" size="18" /></ng-container>
                          <ng-container t>Scratch folder</ng-container>
                          <ng-container d>An empty folder to try things out.</ng-container>
                        </button>
                      </div>
                    </details>
                  </div>
                </div>
                <button foot class="btn btn-primary ms-auto" (click)="step = 1">Continue</button>
              </pk-wizard-step>
            } @else {
              <pk-wizard-step heading="Review your choice" lead="New threads start here.">
                <section class="pk-wizard-box" aria-label="Project">
                  <div class="pk-wizard-summary">
                    <span class="tile ok" aria-hidden="true"><pk-icon name="check" size="20" /></span>
                    <div class="min-w-0"><div class="ds">Project</div><div class="nm">{{project}}</div></div>
                    <button type="button" class="btn btn-sm btn-ghost act" (click)="step = 0">Change</button>
                  </div>
                </section>
                <button foot class="btn btn-ghost" (click)="step = 0">Back</button>
                <button foot class="btn btn-primary ms-auto" (click)="closed = true">Finish</button>
              </pk-wizard-step>
            }
          </pk-wizard>
        </div>
      } @else {
        <button class="btn btn-sm" (click)="step = 0; closed = false">Reopen setup</button>
      }`,
  }),
} satisfies Meta<PkWizard>;

export const ProjectSetup: StoryObj<PkWizard> = {};

export const PhoneProgress: StoryObj<PkWizard> = {
  globals: { viewport: { value: '375-812' } },
  parameters: { compactProgress: true },
};

export const SingleStep: StoryObj<PkWizard> = {
  render: () => ({
    moduleMetadata: { imports: [PkWizardFrame] },
    props: { closed: false },
    template: `
      @if(!closed) {
        <div class="story-full h-dvh">
          <pk-wizard [steps]="[]" stepsLabel="Setup" doneLabel="Complete" closeLabel="Close" (closed)="closed = true">
            <pk-wizard-step heading="Workspace ready" lead="Your threads and files will stay on this computer.">
              <button foot class="btn btn-primary ms-auto" (click)="closed = true">Done</button>
            </pk-wizard-step>
          </pk-wizard>
        </div>
      } @else { <button class="btn btn-sm" (click)="closed = false">Reopen setup</button> }`,
  }),
};

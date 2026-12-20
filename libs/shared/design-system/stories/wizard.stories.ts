import type { Meta, StoryObj } from '@storybook/angular-vite';
import { PkChoice, PkLogo, PkWizard, PkWizardFrame, type PkWizardStep } from '../src';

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
    moduleMetadata: { imports: [PkChoice, PkLogo, PkWizardFrame] },
    props: {
      stepsFor: steps,
      compact: parameters['compactProgress'],
      step: 0,
      closed: false,
      project: 'pi-kit',
      projects: ['pi-kit', 'Documentation'],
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
                <div class="pk-choices">
                  @for(name of projects;track name) {
                    <button pkChoice [letters]="name.slice(0,2)" [pressed]="project===name" [recommended]="$first" (click)="project = name">
                      <span t>{{name}}</span><span d>{{$first ? 'Current workspace' : 'Project guides'}}</span>
                    </button>
                  }
                </div>
                <button foot class="btn btn-primary" (click)="step = 1">Continue</button>
              </pk-wizard-step>
            } @else {
              <pk-wizard-step heading="Review your choice">
                <div class="pk-wizard-box mt-4">{{project}}</div>
                <button foot class="btn btn-ghost" (click)="step = 0">Back</button>
                <button foot class="btn btn-primary" (click)="closed = true">Finish</button>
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
              <button foot class="btn btn-primary" (click)="closed = true">Done</button>
            </pk-wizard-step>
          </pk-wizard>
        </div>
      } @else { <button class="btn btn-sm" (click)="closed = false">Reopen setup</button> }`,
  }),
};

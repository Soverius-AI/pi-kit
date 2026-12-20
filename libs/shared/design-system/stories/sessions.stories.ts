import type { Meta, StoryObj } from '@storybook/angular-vite';
import { useEffect } from 'storybook/preview-api';
import {
  PkIcon,
  PkTip,
  PkProjectTile,
  PkSessionProjectHeading,
  PkSessionRow,
  PkSessionSearch,
  type PkSessionStatus,
} from '../src';

// Keep one fixture per public state so a new status also needs a Storybook example.
const statuses = {
  running: { kind: 'running', tone: 'run', label: 'Running' },
  waiting: { kind: 'waiting', tone: 'wait', label: 'Waiting for you' },
  error: { kind: 'error', tone: 'err', label: 'Run failed' },
  unread: { kind: 'unread', tone: 'plain', label: 'Done, unread' },
  'context-high': { kind: 'context-high', tone: 'err', label: '96% context' },
  context: { kind: 'context', tone: 'warn', label: '78% context' },
  aborted: { kind: 'aborted', tone: 'muted', label: 'Aborted' },
  idle: { kind: 'idle', tone: 'muted', label: 'Idle' },
} satisfies { [K in PkSessionStatus['kind']]: PkSessionStatus & { kind: K } };

const sessions = [
  { title: 'Review keyboard navigation', status: statuses.running, context: 48 },
  { title: 'Upgrade the workspace', status: statuses.waiting },
  { title: 'Investigate the nightly build', status: statuses.error },
  { title: 'Draft release notes', status: statuses.unread },
  { title: 'Compare the two branches', status: statuses['context-high'], context: 96 },
  { title: 'Inspect the dependency cache', status: statuses.context, context: 78 },
  { title: 'Refresh the search index', status: statuses.aborted },
  { title: 'Update the docs', status: statuses.idle },
];

export default {
  title: 'Navigation/Session list',
  args: { project: 'pi-kit', query: '', compact: false },
  argTypes: { project: { control: 'text' }, query: { control: 'text' }, compact: { control: 'boolean' } },
  decorators: [
    (story, { args }) => {
      // The row controls the tooltip, the document controls the layout.
      useEffect(() => {
        const root = document.documentElement;
        if (args['compact']) root.dataset['density'] = 'compact';
        return () => {
          delete root.dataset['density'];
        };
      }, [args['compact']]);
      return story();
    },
  ],
  render: (args) => ({
    moduleMetadata: { imports: [PkIcon, PkSessionProjectHeading, PkSessionSearch, PkSessionRow] },
    props: {
      ...args,
      tile: PkProjectTile,
      selected: sessions[0].title,
      expanded: true,
      matches: (query: string) => sessions.filter((s) => s.title.toLowerCase().includes(query.trim().toLowerCase())),
    },
    template: `
      <section class="mx-auto max-w-sm" aria-label="Sessions">
        <label pkSessionSearch for="sessions" label="Find a thread" tip="Filter by title" [(query)]="query">
          @if(query) { <button class="btn btn-ghost btn-xs" (click)="query = ''">Clear</button> }
        </label>
        <div class="pk-project mt-4" [attr.data-collapsed]="!expanded">
          <button pkSessionProjectHeading type="button" class="w-full" [label]="project"
            [hue]="tile.hueOf(project)" [letter]="tile.letterOf(project)" [attr.aria-expanded]="expanded"
            (click)="expanded = !expanded">
            <pk-icon projectStart class="chev" name="chevron-down" size="14" />
            <span class="tail">
              @if(!query) {
                <span class="pk-count running mini" aria-label="1 running">1</span>
                <span class="pk-count waiting mini" aria-label="1 waiting">1</span>
              } @else {<span class="muted t-xs">{{matches(query).length}}</span>}
            </span>
          </button>
          @if (expanded) {
            @for(session of matches(query); track session.title) {
              <div pkSessionRow [sessionId]="session.title" [label]="session.title" [status]="session.status"
                [activity]="session.status.kind" [stateLabel]="session.status.label" [context]="session.context ?? null"
                [selected]="session.title === selected" [nativeButtonKeys]="true" [compact]="compact" (activated)="selected = $event">
                <span sessionActions class="acts"><span class="when">{{$index + 1}}m</span></span>
              </div>
            } @empty { <p class="p-3 text-sm muted">No matching threads.</p> }
          }
        </div>
      </section>`,
  }),
} satisfies Meta;

export const Project: StoryObj = {};
export const Search: StoryObj = { args: { query: 'build' } };

export const NoMatches: StoryObj = { args: { query: 'migration' } };
export const Compact: StoryObj = { args: { compact: true } };

export const RenameAndArchive: StoryObj = {
  tags: ['full-page'],
  render: () => ({
    moduleMetadata: { imports: [PkSessionRow, PkIcon] },
    props: { title: 'Review navigation', idle: statuses.idle, editing: true, archived: true, selected: false },
    template: `
      <section class="mx-auto max-w-sm">
        <div pkSessionRow sessionId="review" [label]="title" activity="idle" [status]="idle"
          [archived]="archived" [accessibleName]="title + (archived ? ', archived' : '')" [selected]="selected" [nativeButtonKeys]="true" [titleEditor]="editing ? editor : undefined"
          (activated)="selected = true">
          <ng-template #editor>
            <input #field class="input input-xs w-full" aria-label="Thread name" [value]="title"
              (keydown.enter)="$event.stopPropagation(); title = field.value.trim() || title; editing = false"
              (keydown.escape)="editing = false" />
          </ng-template>
          <span sessionActions class="acts" data-actions-visible>
            <button type="button" class="pk-ic" aria-label="Rename" (click)="editing = true"><pk-icon name="pencil" /></button>
            <button type="button" class="pk-ic" [attr.aria-label]="archived ? 'Restore' : 'Archive'" (click)="archived = !archived">
              <pk-icon name="archive" />
            </button>
          </span>
          <span sessionSummary class="sum"><span class="txt">Updated the keyboard shortcuts and focus order.</span></span>
          <span sessionMeta class="ic"><pk-icon name="git-branch" /> main</span>
        </div>
        <p class="t-xs muted mt-3" role="status">{{archived ? 'Archived' : 'Active'}} · {{editing ? 'Enter to save, Esc to cancel' : title}}</p>
      </section>`,
  }),
};

export const WaitingForAnswer: StoryObj = {
  tags: ['full-page'],
  render: () => ({
    moduleMetadata: { imports: [PkSessionRow] },
    props: { answer: '', selected: false, waiting: statuses.waiting, idle: statuses.idle },
    template: `
      <div class="mx-auto max-w-sm">
        @if(!answer) {
          <section class="pk-needs">
            <header>Needs you <span class="n">1</span></header>
            <div class="item">
              <button type="button" class="t" (click)="selected = true">Upgrade the workspace</button>
              <div class="q"><span class="qt">Install dependencies?</span>
                <button class="ans" (click)="answer = 'Allowed'">Allow</button>
                <button class="ans ghost" (click)="answer = 'Denied'">Deny</button>
              </div>
            </div>
          </section>
        }
        <div pkSessionRow class="mt-4" label="Upgrade the workspace" sessionId="upgrade" [status]="answer ? idle : waiting"
          [activity]="answer ? 'idle' : 'waiting'" [selected]="selected" [nativeButtonKeys]="true" (activated)="selected = true">
          <span sessionSummary class="sum">
            @if (!answer) {
              <button class="pk-schip warn" (click)="selected = true">Install dependencies?</button>
              <button class="pk-schip info" (click)="answer = 'Allowed'">Suggested · Allow</button>
            } @else {<span class="txt" role="status">{{answer}}</span>}
          </span>
        </div>
        @if(answer) {<button class="btn btn-ghost btn-sm mt-4" (click)="answer = ''">Reset</button>}
      </div>`,
  }),
};

export const ProjectTiles: StoryObj = {
  tags: ['full-page'],
  render: () => ({
    moduleMetadata: { imports: [PkTip] },
    props: {
      tile: PkProjectTile,
      selected: 'pi-kit',
      projects: [
        { label: 'pi-kit', kind: 'run', tip: '1 running' },
        { label: 'Documentation', kind: 'wait', tip: '1 waiting' },
        { label: 'Build tools', tip: 'Idle' },
        { label: 'Design archive', offline: true, tip: 'Offline' },
      ],
    },
    template: `
      <div class="flex gap-4">
        <nav class="flex w-12 flex-col gap-2 items-center" aria-label="Projects">
          @for(project of projects;track project.label) {
            <button type="button" class="pk-rail-tile" [attr.aria-current]="selected === project.label ? 'true' : null"
              [attr.aria-label]="project.label + ', ' + project.tip" [attr.data-offline]="project.offline ? '' : null"
              [pkTip]="project.label + ' · ' + project.tip" (click)="selected = project.label">
              <span class="pk-ptile" [attr.data-hue]="tile.hueOf(project.label)">{{tile.letterOf(project.label)}}</span>
              @if(project.kind){<span class="dot" [attr.data-kind]="project.kind"></span>}
            </button>
          }
        </nav>
        <output class="t-sm mt-1">{{selected}}</output>
      </div>`,
  }),
};

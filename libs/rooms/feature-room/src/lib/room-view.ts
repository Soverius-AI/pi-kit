import { CdkTrapFocus } from '@angular/cdk/a11y';
import { NgComponentOutlet, NgTemplateOutlet } from '@angular/common';
import {
  Component,
  ElementRef,
  type Type,
  computed,
  effect,
  inject,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import {
  PkAvatar,
  PkEnvGlyph,
  PkIcon,
  PkNotice,
  PkProtectionBadge,
  PkSegmented,
  PkTip,
  PkViewportMenu,
  type PkSegmentOption,
} from '@pi-kit/design-system';
import { Language, TranslocoPipe } from '@pi-kit/i18n';
import { PlaybookProposalSchema, type RoomAction, type RoomImage } from '@pi-kit/protocol';
import {
  OpenRoomStore,
  ROOM_LEAD_CONTROLS,
  ROOM_MCP_APP,
  ROOM_PROSE,
  ROOM_VOICE,
  type RoomRoute,
} from '@pi-kit/rooms/data';
import { RoomAsk } from './room-ask';
import { RoomPlaybook, RoomProposal } from './room-playbook';
import { RoomRuns } from './room-runs';
import { RoomSide } from './room-side';

@Component({
  selector: 'pk-room-view',
  imports: [
    CdkTrapFocus,
    NgComponentOutlet,
    NgTemplateOutlet,
    PkAvatar,
    PkEnvGlyph,
    PkIcon,
    PkNotice,
    PkProtectionBadge,
    PkSegmented,
    PkTip,
    PkViewportMenu,
    RoomAsk,
    RoomPlaybook,
    RoomProposal,
    RoomRuns,
    RoomSide,
    TranslocoPipe,
  ],
  host: {
    class: 'pk-room-view row-start-3 row-span-2 min-h-0',
    'data-testid': 'room-view',
    '(window:resize)': 'resizeSide()',
  },
  template: `
    @if (store.room(); as room) {
      <div class="pk-room-main" [attr.inert]="narrowSide() && side() ? '' : null">
        <header class="pk-room-bar" data-testid="room-bar">
          <span class="pk-room-tag"><pk-icon name="room" size="16" />{{ 'rooms.view.tag' | transloco }}</span>
          @if (renaming()) {
            <input
              #title
              class="input input-sm title-input"
              data-testid="room-title-input"
              maxlength="200"
              [attr.aria-label]="'rooms.view.rename' | transloco"
              [value]="room.title"
              (keydown.enter)="rename(title.value)"
              (keydown.escape)="renaming.set(false)"
              (blur)="rename(title.value)"
            />
          } @else {
            <p class="meta" data-testid="room-meta">
              @if (room.repository) {
                <span class="font-mono">{{ room.repository }}</span> · {{ room.baseCommit.slice(0, 7) }} ·
              } @else {
                <span>{{ 'rooms.create.personal' | transloco }}</span> ·
              }
              {{ hostName() ?? ('rooms.view.hostHere' | transloco) }}
            </p>
          }
          <div class="pk-room-autonomy" data-testid="room-autonomy">
            <pk-segmented
              data-testid="room-mode"
              size="sm"
              [label]="'rooms.view.autonomy' | transloco"
              [options]="modeSegments()"
              #autonomy
              [value]="store.mode()"
              (valueChange)="setAutonomy($event, autonomy)"
            />
            <button
              type="button"
              class="btn btn-ghost btn-xs"
              data-testid="room-pause"
              [attr.aria-pressed]="store.paused()"
              (click)="store.update({ paused: !store.paused() })"
            >
              {{ (store.paused() ? 'rooms.view.resume' : 'rooms.view.pause') | transloco }}
            </button>
            @if (store.paused()) {
              <span class="pk-room-paused" data-testid="room-paused">{{ 'rooms.view.pausedHint' | transloco }}</span>
            }
          </div>
          <details pkViewportMenu class="dropdown dropdown-end">
            <summary
              class="btn btn-ghost btn-sm btn-square list-none"
              data-testid="room-menu"
              [pkTip]="'rooms.view.menu' | transloco"
              [attr.aria-label]="'rooms.view.menu' | transloco"
            >
              <pk-icon name="more" size="18" />
            </summary>
            <ul
              class="dropdown-content menu menu-sm bg-base-100 rounded-box border border-base-300 shadow-lg w-52 p-1 z-40"
            >
              <li>
                <button type="button" data-testid="room-rename" (click)="startRename($event)">
                  <pk-icon name="pencil" size="16" />{{ 'rooms.view.rename' | transloco }}
                </button>
              </li>
              <li>
                <button type="button" data-testid="room-archive" (click)="askArchive($event)">
                  <pk-icon name="archive" size="16" />{{ 'rooms.view.archive' | transloco }}
                </button>
              </li>
            </ul>
          </details>
          <button
            type="button"
            class="btn btn-ghost btn-sm btn-square"
            data-testid="room-side-toggle"
            aria-controls="room-side-panel"
            [attr.aria-expanded]="side()"
            [attr.aria-pressed]="side()"
            [pkTip]="'rooms.view.sideToggle' | transloco"
            [attr.aria-label]="'rooms.view.sideToggle' | transloco"
            (click)="toggleSide()"
          >
            <pk-icon name="sidebar" size="18" class="flip" />
          </button>
        </header>
        <div class="pk-room-scroll" #scroller>
          <div class="pk-room-column">
            @if (store.summary()) {
              <div class="pk-room-summary" data-testid="room-summary">
                <span class="label">{{ 'rooms.view.sharedSummary' | transloco }}</span>
                <p>{{ store.summary() }}</p>
              </div>
            }

            @if (store.loading()) {
              <p class="pk-room-hint">{{ 'rooms.view.loading' | transloco }}</p>
            } @else if (!store.events().length) {
              <p class="pk-room-hint" data-testid="room-empty">{{ 'rooms.view.empty' | transloco }}</p>
            }

            <ol class="pk-room-events" [attr.aria-label]="'rooms.view.conversation' | transloco">
              @for (event of store.events(); track event.seq) {
                @switch (event.kind === 'task' ? 'task' : event.actor) {
                  @case ('owner') {
                    <li class="pk-room-msg me" data-testid="room-message" data-actor="owner">
                      <span class="by">
                        {{ 'rooms.view.you' | transloco }}
                        <pk-avatar [name]="'rooms.view.you' | transloco" kind="person" />
                      </span>
                      <div class="bubble">{{ event.text }}</div>
                      @if (event.images) {
                        <span class="images" data-testid="room-message-images">
                          <pk-icon name="camera" size="14" />{{
                            'rooms.view.imagesN' | transloco: { value1: event.images }
                          }}
                        </span>
                      }
                    </li>
                  }
                  @case ('lead') {
                    @if (event.kind === 'note') {
                      <li class="pk-room-note lead" data-testid="room-lead-note">
                        <pk-icon name="agents" size="16" />
                        @if (event.text.length > 160) {
                          <details>
                            <summary>{{ event.text.slice(0, 160) }}…</summary>
                            @if (prose(); as markdown) {
                              <div class="full md">
                                <ng-container *ngComponentOutlet="markdown; inputs: { text: event.text }" />
                              </div>
                            } @else {
                              <span class="full">{{ event.text }}</span>
                            }
                          </details>
                        } @else {
                          <span>{{ event.text }}</span>
                        }
                      </li>
                    } @else if (event.kind === 'app') {
                      @if (event.app && mcpApp() && store.leadThreadId()) {
                        <li data-testid="room-app">
                          <ng-container
                            *ngComponentOutlet="
                              mcpApp();
                              inputs: {
                                threadId: store.leadThreadId(),
                                ownerId: room.hostInstanceId,
                                app: event.app,
                                id: 'room-app:' + event.seq,
                                send: sendToLead,
                              }
                            "
                          />
                        </li>
                      }
                    } @else {
                      @let host = hostName() ?? ('rooms.view.hostHere' | transloco);
                      <li class="pk-room-msg" data-testid="room-message" data-actor="lead">
                        <span class="by">
                          <pk-avatar
                            [name]="host"
                            participant="lead"
                            [look]="hostLook()"
                            [label]="('rooms.view.lead' | transloco) + ' · ' + host"
                          />
                          <b>{{ 'rooms.view.lead' | transloco }}</b>
                          <span class="kind"
                            ><pk-icon name="agents" size="14" />{{ 'rooms.view.agent' | transloco }}</span
                          >
                          <span class="env">
                            @if (hostLook(); as look) {
                              <pk-env-glyph [look]="look" />
                            }
                            {{ host }}</span
                          >
                        </span>
                        @if (prose(); as markdown) {
                          <div class="text md" data-testid="room-message-markdown">
                            <ng-container *ngComponentOutlet="markdown; inputs: { text: event.text }" />
                          </div>
                        } @else {
                          <div class="text">{{ event.text }}</div>
                        }
                      </li>
                    }
                  }
                  @case ('worker') {
                    <ng-container *ngTemplateOutlet="workerSays; context: { $implicit: event }" />
                  }
                  @case ('consultant') {
                    <li class="pk-room-msg worker" data-testid="room-message" data-actor="consultant">
                      <span class="by">
                        @let consultantLook = store.machineLook(event.environmentId ?? room.hostInstanceId);
                        <pk-avatar
                          [name]="consultantMachine(event.environmentId)"
                          participant="consultant"
                          [look]="consultantLook"
                          [label]="(event.role ?? '') + ' · ' + consultantMachine(event.environmentId)"
                        />
                        <b data-testid="room-message-role">{{ event.role }}</b>
                        <span class="kind"
                          ><pk-icon name="agents" size="14" />{{ 'rooms.view.consultant' | transloco }}</span
                        >
                        <span class="env" data-testid="room-message-machine">
                          @if (consultantLook; as look) {
                            <pk-env-glyph [look]="look" />
                          }
                          {{ consultantMachine(event.environmentId) }}</span
                        >
                      </span>
                      @if (prose(); as markdown) {
                        <div class="text md">
                          <ng-container *ngComponentOutlet="markdown; inputs: { text: event.text }" />
                        </div>
                      } @else {
                        <div class="text">{{ event.text }}</div>
                      }
                    </li>
                  }
                  @default {
                    @if (event.kind === 'task' && event.taskId && firstTaskEvents().has(event.seq)) {
                      @if (taskById().get(event.taskId); as task) {
                        <li
                          class="pk-room-task"
                          data-testid="room-task"
                          [attr.data-state]="task.state"
                          [attr.data-task]="task.id"
                        >
                          <div class="head">
                            <pk-icon name="agents" size="16" />
                            <span class="label">{{ 'rooms.task.label' | transloco }}</span>
                            <b class="title">{{ task.title }}</b>
                            <span class="state" [attr.data-state]="task.state">{{
                              'rooms.task.state.' + task.state | transloco
                            }}</span>
                            @if (task.review === 'pending') {
                              <span class="review" data-testid="room-task-review" data-review="pending">{{
                                'rooms.task.reviewing' | transloco
                              }}</span>
                            } @else if (task.review === 'accepted') {
                              <span class="review" data-testid="room-task-review" data-review="accepted">{{
                                'rooms.task.reviewedN' | transloco: { value1: task.reviewRounds + 1 }
                              }}</span>
                            }
                          </div>
                          <p class="brief">{{ task.brief }}</p>
                          @if (task.acceptance) {
                            <p class="acceptance">
                              <span>{{ 'rooms.task.doneWhen' | transloco }}</span> {{ task.acceptance }}
                            </p>
                          }
                          <p class="where">
                            {{ 'rooms.task.runsOn' | transloco }}
                            {{ store.environmentName(task.environmentId) ?? ('rooms.view.hostHere' | transloco) }} ·
                            <span class="font-mono">{{ task.base.slice(0, 7) }}</span>
                            @if (task.branch) {
                              · <span class="font-mono">{{ task.branch }}</span>
                            }
                          </p>
                          @if (task.state === 'running' && task.questions.length) {
                            <pk-room-ask
                              data-testid="room-task-question"
                              [questions]="task.questions"
                              [busy]="store.acting() === task.id"
                              [label]="'rooms.task.needsYou' | transloco"
                              (answered)="store.answer(task.id, $event)"
                            />
                          }
                          @if (task.report) {
                            @if (prose(); as markdown) {
                              <div class="report md" data-testid="room-task-report">
                                <ng-container *ngComponentOutlet="markdown; inputs: { text: task.report }" />
                              </div>
                            } @else {
                              <div class="report" data-testid="room-task-report">{{ task.report }}</div>
                            }
                          }
                          @if (task.files.length) {
                            <ul class="files" data-testid="room-task-files">
                              @for (file of task.files; track file.path) {
                                <li>
                                  <span class="font-mono path">{{ file.path }}</span>
                                  <span class="add">+{{ file.added }}</span>
                                  <span class="del">−{{ file.removed }}</span>
                                </li>
                              }
                            </ul>
                          }
                          <div class="actions">
                            @switch (task.state) {
                              @case ('proposed') {
                                @if (choosing() === task.id) {
                                  <div class="run-on" role="group" [attr.aria-label]="'rooms.task.runOn' | transloco">
                                    <span class="label">{{ 'rooms.task.runOn' | transloco }}</span>
                                    @for (worker of store.workers(); track worker.environmentId) {
                                      <button
                                        type="button"
                                        class="btn btn-sm"
                                        data-testid="room-task-run-on"
                                        [attr.data-environment]="worker.environmentId"
                                        [class.btn-primary]="worker.local"
                                        [disabled]="!worker.ready || store.acting() === task.id"
                                        [title]="worker.reason ?? ''"
                                        (click)="runOn(task.id, worker.environmentId)"
                                      >
                                        {{ worker.local ? ('rooms.view.hostHere' | transloco) : worker.name }}
                                      </button>
                                    }
                                  </div>
                                } @else {
                                  <button
                                    type="button"
                                    class="btn btn-primary btn-sm"
                                    data-testid="room-task-approve"
                                    [disabled]="store.acting() === task.id"
                                    (click)="approve(task.id)"
                                  >
                                    {{ 'rooms.task.approve' | transloco }}
                                  </button>
                                }
                                <button
                                  type="button"
                                  class="btn btn-ghost btn-sm"
                                  data-testid="room-task-decline"
                                  [disabled]="store.acting() === task.id"
                                  (click)="store.act(task.id, 'decline')"
                                >
                                  {{ 'rooms.task.decline' | transloco }}
                                </button>
                              }
                              @case ('running') {
                                <span class="working">{{ 'rooms.task.working' | transloco }}</span>
                                <button
                                  type="button"
                                  class="btn btn-ghost btn-sm"
                                  data-testid="room-task-stop"
                                  [disabled]="store.acting() === task.id"
                                  (click)="store.act(task.id, 'stop')"
                                >
                                  <pk-icon name="stop" />{{ 'rooms.task.stop' | transloco }}
                                </button>
                              }
                              @case ('submitted') {
                                @if (task.files.length) {
                                  <button
                                    type="button"
                                    class="btn btn-primary btn-sm"
                                    data-testid="room-task-integrate"
                                    [disabled]="store.acting() === task.id"
                                    (click)="store.act(task.id, 'integrate')"
                                  >
                                    <pk-icon name="git-merge" />{{ 'rooms.task.integrate' | transloco }}
                                  </button>
                                }
                              }
                            }
                          </div>
                        </li>
                      }
                    } @else if (event.actor === 'worker') {
                      <ng-container *ngTemplateOutlet="workerSays; context: { $implicit: event }" />
                    } @else {
                      <li class="pk-room-note" data-testid="room-note">
                        <pk-icon name="alert-circle" size="16" />
                        <span>{{ event.text }}</span>
                      </li>
                    }
                  }
                }
              }
              @for (action of store.pendingActions(); track action.id) {
                @let playbook = action.kind === 'playbook';
                <li
                  class="pk-room-task pk-room-action"
                  data-testid="room-action"
                  [attr.data-action]="action.id"
                  [attr.data-kind]="action.kind"
                >
                  <div class="head">
                    <pk-icon [name]="playbook ? 'skill' : 'lock'" size="16" />
                    <span class="label">{{
                      (playbook && action.payload['create'] === true
                        ? 'rooms.action.newPlaybook'
                        : 'rooms.action.' + action.kind
                      ) | transloco
                    }}</span>
                    <b class="title">{{ action.name }}</b>
                  </div>
                  <p class="brief">{{ action.summary }}</p>
                  @if (playbook) {
                    <pk-room-proposal [action]="action" />
                  } @else if (argvOf(action.payload); as argv) {
                    <pre class="argv" data-testid="room-action-argv">{{ argv }}</pre>
                  }
                  <div class="actions">
                    <button
                      type="button"
                      class="btn btn-primary btn-sm"
                      data-testid="room-action-approve"
                      [disabled]="store.acting() === action.id || (playbook && !readable(action))"
                      (click)="store.decide(action.id, 'approve')"
                    >
                      {{
                        (playbook
                          ? 'rooms.action.apply'
                          : action.kind === 'call'
                            ? 'rooms.action.run'
                            : 'rooms.action.move'
                        ) | transloco
                      }}
                    </button>
                    <button
                      type="button"
                      class="btn btn-ghost btn-sm"
                      data-testid="room-action-discard"
                      [disabled]="store.acting() === action.id"
                      (click)="store.decide(action.id, 'discard')"
                    >
                      {{ 'rooms.action.discard' | transloco }}
                    </button>
                  </div>
                </li>
              }
              @for (speaker of liveSpeakers(); track speaker.id) {
                <li
                  class="pk-room-msg"
                  data-testid="room-live"
                  [class.worker]="speaker.actor !== 'lead'"
                  [attr.data-actor]="speaker.actor"
                >
                  <span class="by">
                    @let machine = speaker.environmentId ?? room.hostInstanceId;
                    <pk-avatar
                      [name]="workerName(machine)"
                      [participant]="speaker.actor"
                      [look]="store.machineLook(machine)"
                      [label]="
                        (speaker.role ?? ('rooms.view.' + speaker.actor | transloco)) + ' · ' + workerName(machine)
                      "
                    />
                    <b>{{ speaker.role ?? ('rooms.view.' + speaker.actor | transloco) }}</b>
                    <span class="kind"
                      ><pk-icon name="agents" size="14" />{{
                        (speaker.actor === 'consultant' ? 'rooms.view.consultant' : 'rooms.view.agent') | transloco
                      }}</span
                    >
                    @if (speaker.taskId && taskById().get(speaker.taskId); as task) {
                      <span class="task-ref">{{ task.title }}</span>
                    }
                    @if (speaker.activity) {
                      <span class="pk-room-activity" data-testid="room-live-activity"
                        ><span class="loading loading-spinner loading-xs"></span
                        >{{ 'rooms.view.usingTool' | transloco: { value1: speaker.activity } }}</span
                      >
                    }
                  </span>
                  @if (speaker.text) {
                    @if (prose(); as markdown) {
                      <div class="text md" data-testid="room-live-text">
                        <ng-container *ngComponentOutlet="markdown; inputs: { text: speaker.text, streaming: true }" />
                      </div>
                    } @else {
                      <div class="text" data-testid="room-live-text">{{ speaker.text }}</div>
                    }
                  } @else if (!speaker.activity) {
                    <div class="text thinking">{{ 'rooms.view.thinking' | transloco }}</div>
                  }
                </li>
              }
              @if (store.lead() === 'working' && (store.leadQuestions().length || !leadSpeaking())) {
                <li class="pk-room-msg" data-testid="room-lead-working">
                  <span class="by">
                    <pk-avatar
                      [name]="hostName() ?? ('rooms.view.hostHere' | transloco)"
                      participant="lead"
                      [look]="hostLook()"
                    />
                    <b>{{ 'rooms.view.lead' | transloco }}</b>
                    <span class="kind"><pk-icon name="agents" size="14" />{{ 'rooms.view.agent' | transloco }}</span>
                  </span>
                  @if (store.leadQuestions().length) {
                    <pk-room-ask
                      data-testid="room-lead-question"
                      [questions]="store.leadQuestions()"
                      [busy]="store.acting() === 'lead'"
                      [label]="'rooms.view.leadNeedsYou' | transloco"
                      (answered)="store.answerLead($event)"
                    />
                  } @else {
                    <div class="text thinking">{{ 'rooms.view.thinking' | transloco }}</div>
                  }
                </li>
              }
            </ol>
            <ng-template #workerSays let-event>
              <li class="pk-room-msg worker" data-testid="room-message" data-actor="worker">
                <span class="by">
                  @let workerLook = store.machineLook(event.environmentId);
                  <pk-avatar
                    [name]="workerName(event.environmentId)"
                    participant="worker"
                    [look]="workerLook"
                    [label]="('rooms.view.worker' | transloco) + ' · ' + workerName(event.environmentId)"
                  />
                  <b>{{ 'rooms.view.worker' | transloco }}</b>
                  <span class="kind"><pk-icon name="agents" size="14" />{{ 'rooms.view.agent' | transloco }}</span>
                  <span class="env" data-testid="room-message-machine">
                    @if (workerLook; as look) {
                      <pk-env-glyph [look]="look" />
                    }
                    {{ workerName(event.environmentId) }}</span
                  >
                  @if (event.taskId && taskById().get(event.taskId); as task) {
                    <span class="task-ref">{{ task.title }}</span>
                  }
                </span>
                @if (prose(); as markdown) {
                  <div class="text md" data-testid="room-message-markdown">
                    <ng-container *ngComponentOutlet="markdown; inputs: { text: event.text }" />
                  </div>
                } @else {
                  <div class="text">{{ event.text }}</div>
                }
              </li>
            </ng-template>
          </div>
        </div>

        <div
          class="pk-room-column pk-room-composer"
          tabindex="-1"
          [class.expanded]="expanded()"
          [attr.role]="expanded() ? 'dialog' : null"
          [attr.aria-modal]="expanded() || null"
          [attr.aria-label]="expanded() ? room.title : null"
          [cdkTrapFocus]="expanded()"
          (keydown.escape)="closeEditor($event)"
        >
          @if (store.error(); as message) {
            <pk-notice class="mt-0 mb-2" tone="error" [text]="message" />
          }
          <div class="pk-room-well">
            @if (expanded()) {
              <h2 class="truncate">{{ room.title }}</h2>
            }
            @let toggleLabel = (expanded() ? 'rooms.view.exitFullscreen' : 'rooms.view.fullscreen') | transloco;
            <button
              type="button"
              class="btn btn-ghost btn-sm btn-square pk-room-expand"
              data-testid="room-expand"
              [pkTip]="toggleLabel"
              [attr.aria-label]="toggleLabel"
              [attr.aria-expanded]="expanded()"
              (click)="toggleEditor()"
            >
              <pk-icon [name]="expanded() ? 'minimize' : 'maximize'" size="16" />
            </button>
            @if (images().length) {
              <ul class="pk-room-attachments" data-testid="room-attachments">
                @for (image of images(); track $index) {
                  <li>
                    <img [src]="'data:' + image.mimeType + ';base64,' + image.data" alt="" />
                    <button
                      type="button"
                      class="remove"
                      [attr.aria-label]="
                        $count > 1
                          ? ('rooms.view.removeImageN' | transloco: { value1: $index + 1, value2: $count })
                          : ('rooms.view.removeImage' | transloco)
                      "
                      (click)="removeImage($index)"
                    >
                      <pk-icon name="close" size="14" />
                    </button>
                  </li>
                }
              </ul>
            }
            <textarea
              #field
              rows="1"
              data-testid="room-draft"
              [attr.aria-label]="'rooms.view.message' | transloco"
              [placeholder]="
                (route() === 'lead' ? 'rooms.view.messagePlaceholder' : 'rooms.view.postPlaceholder') | transloco
              "
              [value]="draft()"
              (input)="draft.set(field.value)"
              (keydown)="onDraftKeydown($event)"
              (paste)="paste($event)"
            ></textarea>
            @if (voice) {
              <ng-container *ngComponentOutlet="voice.hint" />
            }
            <span class="hint" aria-live="polite">
              @if (hintKey(); as key) {
                {{ key | transloco }}
              }
            </span>
            <div class="row pk-room-actions">
              <input
                #picker
                type="file"
                hidden
                multiple
                accept="image/png,image/jpeg,image/gif,image/webp"
                data-testid="room-image-input"
                (change)="pick(picker)"
              />
              <button
                type="button"
                class="btn btn-ghost btn-sm btn-square"
                data-testid="room-attach"
                [pkTip]="(route() === 'lead' ? 'rooms.view.attachImages' : 'rooms.view.attachOnlyLead') | transloco"
                [attr.aria-label]="'rooms.view.attachImages' | transloco"
                [disabled]="route() !== 'lead' || !imageSlots()"
                (click)="picker.click()"
              >
                <pk-icon name="plus" />
              </button>
              <div class="pk-room-tools">
                <div class="row">
                  <pk-segmented
                    data-testid="room-route"
                    size="xs"
                    [label]="'rooms.view.route' | transloco"
                    [options]="routeSegments()"
                    [value]="route()"
                    (valueChange)="route.set($event === 'none' ? 'none' : 'lead')"
                  />
                  <select
                    #compactRoute
                    class="select select-xs pk-room-route-select"
                    data-testid="room-route-select"
                    [attr.aria-label]="'rooms.view.route' | transloco"
                    (change)="route.set(compactRoute.value === 'none' ? 'none' : 'lead')"
                  >
                    @for (option of routeSegments(); track option.value) {
                      <option [value]="option.value" [selected]="route() === option.value">{{ option.label }}</option>
                    }
                  </select>
                  @if (controls(); as picker) {
                    @if (store.leadThreadId(); as leadThreadId) {
                      <ng-container
                        *ngComponentOutlet="picker; inputs: { threadId: leadThreadId, ownerId: room.hostInstanceId }"
                      />
                    }
                  }
                  <button
                    type="button"
                    class="pk-room-lock btn-square"
                    data-testid="room-lead-lock"
                    [pkTip]="protectionTip()"
                    [attr.aria-label]="protectionLabel()"
                    [attr.aria-description]="'rooms.view.readOnlyTip' | transloco"
                    [attr.data-mode]="store.protection()?.mode ?? 'unknown'"
                    [attr.data-protection-state]="store.protection()?.state ?? 'unknown'"
                    [attr.aria-pressed]="store.protection() ? sandboxed() : null"
                    [attr.aria-busy]="store.protectionBusy()"
                    [disabled]="protectionDisabled()"
                    (click)="store.setSandboxed(!sandboxed())"
                  >
                    @if (store.protection(); as protection) {
                      <pk-protection-badge
                        [mode]="protection.mode"
                        [active]="sandboxActive()"
                        [attention]="protectionAttention()"
                        [busy]="store.protectionBusy()"
                      />
                    } @else {
                      <pk-icon name="lock" size="16" />
                    }
                  </button>
                </div>
              </div>
              @if (voice) {
                <ng-container *ngComponentOutlet="voice.button; inputs: { standalone: true }" />
              }
              <button
                type="button"
                class="btn btn-primary btn-sm btn-circle"
                data-testid="room-send"
                [attr.aria-label]="'rooms.view.send' | transloco"
                [attr.aria-keyshortcuts]="expanded() ? 'Control+Enter Meta+Enter' : 'Enter'"
                [disabled]="!canSend()"
                (click)="send()"
              >
                <pk-icon name="arrow-up" />
              </button>
            </div>
          </div>
        </div>
      </div>
      @if (side()) {
        <button
          type="button"
          class="pk-room-side-backdrop"
          data-testid="room-side-backdrop"
          tabindex="-1"
          [attr.aria-label]="'rooms.side.close' | transloco"
          (click)="closeSide()"
        ></button>
        <pk-room-side
          id="room-side-panel"
          [attr.role]="narrowSide() ? 'dialog' : 'complementary'"
          [attr.aria-modal]="narrowSide() ? 'true' : null"
          [attr.aria-label]="'rooms.view.sideToggle' | transloco"
          [cdkTrapFocus]="narrowSide()"
          [cdkTrapFocusAutoCapture]="narrowSide()"
          (keydown.escape)="closeSide(); $event.stopPropagation()"
          (closed)="closeSide()"
          (openPlaybook)="openPanel('overview')"
          (openRun)="openPanel('runs', $event)"
          (focusTask)="showTask($event)"
          (focusAction)="showAction($event)"
        />
      }
      @if (panel()) {
        <dialog
          class="modal modal-open pk-room-playbook-dialog"
          data-testid="room-playbook-dialog"
          tabindex="-1"
          aria-modal="true"
          [attr.aria-label]="'rooms.view.playbookPick' | transloco"
          (keydown.escape)="panel.set(false); $event.stopPropagation()"
        >
          <div class="modal-box pk-room-playbook-box" cdkTrapFocus [cdkTrapFocusAutoCapture]="true">
            @if (store.playbook()) {
              <pk-room-playbook
                [(tab)]="panelTab"
                [(run)]="panelRun"
                (askChange)="askToChange()"
                (closed)="panel.set(false)"
              />
            } @else {
              <div class="pk-room-runs-only" data-testid="room-runs-dialog">
                <header>
                  <h2>{{ 'rooms.runs.title' | transloco }}</h2>
                  <button
                    type="button"
                    class="btn btn-ghost btn-xs btn-square"
                    [attr.aria-label]="'rooms.playbook.close' | transloco"
                    (click)="panel.set(false)"
                  >
                    <pk-icon name="close" size="14" />
                  </button>
                </header>
                <pk-room-runs [(selected)]="panelRun" />
              </div>
            }
          </div>
          <form method="dialog" class="modal-backdrop">
            <button type="button" (click)="panel.set(false)">{{ 'rooms.playbook.close' | transloco }}</button>
          </form>
        </dialog>
      }
      @if (archiving()) {
        <dialog class="modal modal-open" aria-labelledby="room-archive-title" data-testid="room-archive-dialog">
          <div class="modal-box">
            <h3 id="room-archive-title" class="font-medium text-lg">{{ 'rooms.view.archiveTitle' | transloco }}</h3>
            <p class="py-3 text-sm">{{ 'rooms.view.archiveText' | transloco: { value1: room.title } }}</p>
            @if (runningTasks(); as running) {
              <fieldset class="flex flex-col gap-2 text-sm" data-testid="room-archive-running">
                <legend class="mb-1">{{ 'rooms.view.archiveRunningN' | transloco: { value1: running } }}</legend>
                <label class="flex items-center gap-2">
                  <input
                    type="radio"
                    class="radio radio-sm"
                    name="room-archive-tasks"
                    data-testid="room-archive-stop"
                    [checked]="stopTasks()"
                    (change)="stopTasks.set(true)"
                  />{{ 'rooms.view.archiveStop' | transloco }}
                </label>
                <label class="flex items-center gap-2">
                  <input
                    type="radio"
                    class="radio radio-sm"
                    name="room-archive-tasks"
                    data-testid="room-archive-leave"
                    [checked]="!stopTasks()"
                    (change)="stopTasks.set(false)"
                  />{{ 'rooms.view.archiveLeave' | transloco }}
                </label>
              </fieldset>
            }
            <div class="modal-action">
              <button class="btn btn-ghost btn-sm" type="button" (click)="archiving.set(false)">
                {{ 'rooms.view.cancel' | transloco }}
              </button>
              <button
                class="btn btn-primary btn-sm"
                type="button"
                data-testid="room-archive-confirm"
                [disabled]="archiveBusy()"
                (click)="archive()"
              >
                {{ 'rooms.view.archiveConfirm' | transloco }}
              </button>
            </div>
          </div>
          <form method="dialog" class="modal-backdrop">
            <button type="button" (click)="archiving.set(false)">{{ 'rooms.view.cancel' | transloco }}</button>
          </form>
        </dialog>
      }
    }
  `,
})
export class RoomView {
  protected readonly store = inject(OpenRoomStore);
  protected readonly route = signal<RoomRoute>('lead');
  protected readonly draft = signal('');
  protected readonly expanded = signal(false);
  protected readonly images = signal<RoomImage[]>([]);
  private readonly readingImages = signal(0);
  protected readonly imageSlots = computed(() => 6 - this.images().length - this.readingImages());
  protected readonly choosing = signal<string | undefined>(undefined);
  protected readonly taskById = computed(() => new Map(this.store.tasks().map((task) => [task.id, task] as const)));
  protected readonly firstTaskEvents = computed(() => {
    const seen = new Set<string>();
    const first = new Set<number>();
    for (const event of this.store.events())
      if (event.kind === 'task' && event.taskId && !seen.has(event.taskId)) {
        seen.add(event.taskId);
        first.add(event.seq);
      }
    return first;
  });
  // The pending question already identifies its tool. Keep streamed prose and unrelated activity visible.
  protected readonly liveSpeakers = computed(() => {
    const live = this.store.live();
    const questions = this.store.leadQuestions();
    if (!questions.length) return live;
    return live.filter(
      (speaker) =>
        speaker.actor !== 'lead' || speaker.text || !questions.some((q) => q.tool && q.tool === speaker.activity),
    );
  });
  protected readonly leadSpeaking = computed(() => this.store.live().some((speaker) => speaker.actor === 'lead'));
  protected readonly hostName = computed(() => this.store.machineName(this.store.room()?.hostInstanceId));
  protected readonly hostLook = computed(() => this.store.machineLook(this.store.room()?.hostInstanceId));
  protected workerName(environmentId: string | null | undefined): string {
    return this.store.machineName(environmentId) ?? environmentId?.slice(0, 8) ?? '?';
  }
  protected consultantMachine(environmentId: string | null | undefined): string {
    return environmentId
      ? this.workerName(environmentId)
      : (this.hostName() ?? this.workerName(this.store.room()?.hostInstanceId));
  }
  protected argvOf(payload: Record<string, unknown>): string | undefined {
    const mcp = payload['mcp'] as { server?: unknown; tool?: unknown; args?: unknown } | undefined;
    if (mcp && typeof mcp.server === 'string' && typeof mcp.tool === 'string')
      return `${mcp.server} · ${mcp.tool} ${JSON.stringify(mcp.args ?? {}, null, 2)}`;
    const argv = payload['argv'];
    return Array.isArray(argv)
      ? argv
          .map(String)
          .map((part) => (/^[\w./:=@,+-]+$/.test(part) ? part : `'${part.replaceAll("'", `'\\''`)}'`))
          .join(' ')
      : undefined;
  }
  protected readonly panel = signal(false);
  protected readonly panelTab = signal('overview');
  protected readonly panelRun = signal<string | undefined>(undefined);
  protected openPanel(tab: string, run?: string): void {
    if (this.narrowSide()) this.closeSide();
    this.panelTab.set(tab);
    this.panelRun.set(run);
    this.panel.set(true);
  }
  private readonly field = viewChild<ElementRef<HTMLTextAreaElement>>('field');
  protected readable(action: RoomAction): boolean {
    return PlaybookProposalSchema.safeParse(action.payload).success;
  }
  protected askToChange(): void {
    this.panel.set(false);
    this.route.set('lead');
    this.draft.set(this.translate('rooms.playbook.changeMessage'));
    queueMicrotask(() => {
      const field = this.field()?.nativeElement;
      field?.focus();
      field?.setSelectionRange(field.value.length, field.value.length);
    });
  }
  protected readonly modes = ['supervised', 'assisted'] as const;
  protected readonly modeSegments = computed<PkSegmentOption[]>(() =>
    this.modes.map((mode) => ({
      value: mode,
      label: this.translate(`rooms.view.mode.${mode}`),
      tip: this.translate(`rooms.view.modeTip.${mode}`),
      testId: `room-mode-${mode}`,
    })),
  );
  protected readonly routeSegments = computed<PkSegmentOption[]>(() => [
    { value: 'lead', label: this.translate('rooms.view.lead'), icon: 'agents', testId: 'route-lead' },
    { value: 'none', label: this.translate('rooms.view.justPost'), testId: 'route-none' },
  ]);

  protected async setAutonomy(value: string | undefined, control: PkSegmented): Promise<void> {
    const mode = this.modes.find((item) => item === value);
    if (mode && mode !== this.store.mode()) await this.store.update({ mode });
    control.value.set(this.store.mode());
  }
  private static readonly SIDE_KEY = 'pi-kit.roomSide';
  protected readonly narrowSide = signal(window.matchMedia('(max-width: 900px)').matches);
  private readonly desktopSide = signal(RoomView.storedSide());
  private readonly mobileSide = signal(false);
  protected readonly side = computed(() => (this.narrowSide() ? this.mobileSide() : this.desktopSide()));
  protected readonly renaming = signal(false);
  protected readonly archiving = signal(false);
  protected readonly archiveBusy = signal(false);
  protected readonly stopTasks = signal(true);
  protected readonly runningTasks = computed(
    () => this.store.tasks().filter((task) => task.state === 'running').length,
  );
  private readonly translate = inject(Language).t;
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly titleField = viewChild<ElementRef<HTMLInputElement>>('title');
  private static storedSide(): boolean {
    try {
      return localStorage.getItem(RoomView.SIDE_KEY) !== 'closed';
    } catch {
      return true;
    }
  }
  protected toggleSide(): void {
    this.setSide(!this.side());
  }
  protected closeSide(): void {
    this.setSide(false);
  }
  protected resizeSide(): void {
    const narrow = window.matchMedia('(max-width: 900px)').matches;
    if (narrow !== this.narrowSide()) this.mobileSide.set(false);
    this.narrowSide.set(narrow);
  }
  private setSide(open: boolean): void {
    if (this.narrowSide()) {
      this.mobileSide.set(open);
      return;
    }
    this.desktopSide.set(open);
    try {
      localStorage.setItem(RoomView.SIDE_KEY, open ? 'open' : 'closed');
    } catch {
      return;
    }
  }
  protected startRename(event: Event): void {
    (event.target as HTMLElement).closest('details')?.removeAttribute('open');
    this.renaming.set(true);
    queueMicrotask(() => {
      const field = this.titleField()?.nativeElement;
      field?.focus();
      field?.select();
    });
  }
  protected rename(value: string): void {
    if (!this.renaming()) return;
    this.renaming.set(false);
    const title = value.trim();
    if (title && title !== this.store.room()?.title) void this.store.update({ title });
  }
  protected askArchive(event: Event): void {
    (event.target as HTMLElement).closest('details')?.removeAttribute('open');
    this.stopTasks.set(true);
    this.archiving.set(true);
  }
  protected async archive(): Promise<void> {
    this.archiveBusy.set(true);
    const archived = await this.store.archive(this.runningTasks() > 0 && this.stopTasks());
    this.archiveBusy.set(false);
    if (archived) this.archiving.set(false);
  }
  protected showTask(taskId: string): void {
    if (this.narrowSide()) this.closeSide();
    const card = this.host.nativeElement.querySelector<HTMLElement>(`[data-task="${CSS.escape(taskId)}"]`);
    card?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    card?.classList.add('flash');
    setTimeout(() => card?.classList.remove('flash'), 1600);
  }
  protected showAction(actionId: string): void {
    if (this.narrowSide()) this.closeSide();
    const card = this.host.nativeElement.querySelector<HTMLElement>(`[data-action="${CSS.escape(actionId)}"]`);
    card?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    card?.classList.add('flash');
    setTimeout(() => card?.classList.remove('flash'), 1600);
  }
  private static readonly TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
  protected readonly voice = inject(ROOM_VOICE, { optional: true });
  private readonly roomId = computed(() => this.store.room()?.id);
  private readonly controlsLoader = inject(ROOM_LEAD_CONTROLS, { optional: true });
  private readonly proseLoader = inject(ROOM_PROSE, { optional: true });
  private readonly mcpAppLoader = inject(ROOM_MCP_APP, { optional: true });
  protected readonly prose = signal<Type<unknown> | null>(null);
  protected readonly mcpApp = signal<Type<unknown> | null>(null);
  protected readonly sendToLead = (text: string): void => void this.store.post(text, 'lead');
  protected readonly controls = signal<Type<unknown> | null>(null);
  protected readonly sandboxed = computed(() => this.store.protection()?.mode === 'sandboxed');
  protected readonly sandboxActive = computed(
    () => this.sandboxed() && ['active', 'experimental'].includes(this.store.protection()?.state ?? ''),
  );
  protected readonly protectionAttention = computed(() =>
    ['unavailable', 'setup-required', 'recovery-required', 'experimental'].includes(
      this.store.protection()?.state ?? '',
    ),
  );
  protected readonly protectionDisabled = computed(
    () =>
      this.store.cloud ||
      !this.store.leadThreadId() ||
      !this.store.protection() ||
      this.store.protectionBusy() ||
      this.store.lead() === 'working' ||
      ['starting', 'recovery-required'].includes(this.store.protection()?.state ?? ''),
  );
  protected readonly protectionLabel = computed(() => {
    const protection = this.store.protection();
    if (!protection) return this.translate('rooms.view.readOnly');
    if (protection.state === 'recovery-required') return this.translate('rooms.view.readOnlyRecovery');
    if (protection.mode === 'bypass') return this.translate('rooms.view.readOnlyHost');
    const key =
      protection.state === 'unavailable'
        ? 'readOnlyUnavailable'
        : protection.state === 'setup-required'
          ? 'readOnlySetup'
          : protection.state === 'starting'
            ? 'readOnlyStarting'
            : protection.state === 'idle'
              ? 'readOnlySandboxSelected'
              : 'readOnlySandboxed';
    return this.translate('rooms.view.' + key);
  });
  protected readonly protectionTip = computed(() => {
    const protection = this.store.protection();
    const status =
      protection && this.protectionAttention()
        ? this.translate('chat.threadProtection.status.' + protection.state)
        : undefined;
    const action = this.protectionDisabled()
      ? undefined
      : this.translate(this.sandboxed() ? 'rooms.view.sandboxOffTip' : 'rooms.view.sandboxOnTip');
    return [this.protectionLabel(), status, protection?.reason, action]
      .filter((part): part is string => !!part)
      .map((part) => (/[.!?…。！？]$/u.test(part) ? part : part + '.'))
      .join(' ');
  });
  // Idle has no hint: the placeholder already names the route.
  protected readonly hintKey = computed(() => {
    if (this.route() !== 'lead') return this.images().length ? 'rooms.view.hintImages' : undefined;
    if (this.store.leadQuestions().length) return 'rooms.view.hintWaits';
    return this.store.lead() === 'working' ? 'rooms.view.hintBusy' : undefined;
  });
  private readonly scroller = viewChild<ElementRef<HTMLElement>>('scroller');

  constructor() {
    effect((cleanup) => {
      const roomId = this.roomId();
      if (!this.voice || !roomId) return;
      cleanup(
        this.voice.bindComposer((text, send) => {
          if (this.roomId() !== roomId) return;
          return this.insertDictation(text, send);
        }),
      );
    });
    void this.proseLoader?.().then((type) => this.prose.set(type));
    // On phones the keyboard can shrink and pan the visual viewport without resizing the page.
    effect((cleanup) => {
      const viewport = window.visualViewport;
      if (!this.expanded() || !viewport) return;
      const style = this.host.nativeElement.style;
      const fit = () => {
        if (viewport.scale !== 1) return;
        style.setProperty('--room-editor-top', `${viewport.offsetTop}px`);
        style.setProperty('--room-editor-height', `${viewport.height}px`);
      };
      fit();
      viewport.addEventListener('resize', fit);
      viewport.addEventListener('scroll', fit);
      cleanup(() => {
        viewport.removeEventListener('resize', fit);
        viewport.removeEventListener('scroll', fit);
        style.removeProperty('--room-editor-top');
        style.removeProperty('--room-editor-height');
      });
    });
    effect(() => {
      if (this.store.leadThreadId() && !this.controls() && this.controlsLoader)
        untracked(() => void this.controlsLoader?.().then((type) => this.controls.set(type)));
    });
    effect(() => {
      if (this.store.events().some((event) => event.kind === 'app') && !this.mcpApp() && this.mcpAppLoader)
        untracked(() => void this.mcpAppLoader?.().then((type) => this.mcpApp.set(type)));
    });
    effect(() => {
      this.store.events();
      this.store.lead();
      this.store.live();
      untracked(() =>
        queueMicrotask(() => {
          const el = this.scroller()?.nativeElement;
          if (el) el.scrollTop = el.scrollHeight;
        }),
      );
    });
  }

  private insertDictation(text: string, send: boolean): void | Promise<void> {
    const field = this.field()?.nativeElement;
    if (!field) return;
    const { value, selectionStart: start, selectionEnd: end } = field;
    const left = start && !/\s/.test(value[start - 1]) ? ' ' : '';
    const right = end < value.length && !/\s/.test(value[end]) ? ' ' : '';
    field.setRangeText(left + text.trim() + right, start, end, 'end');
    this.draft.set(field.value);
    field.focus({ preventScroll: true });
    if (send) return this.send();
  }

  // Images only go to the lead: a plain post waits until they are removed or the route returns to Lead.
  protected canSend(): boolean {
    if (!this.draft().trim() || this.store.sending() || this.readingImages() || this.voice?.active()) return false;
    if (this.route() !== 'lead') return this.images().length === 0;
    return this.store.leadQuestions().length === 0;
  }

  protected toggleEditor(): void {
    this.expanded.update((open) => !open);
    this.field()?.nativeElement.focus({ preventScroll: true });
  }

  protected closeEditor(event: Event): void {
    if (!this.expanded() || event.defaultPrevented || (event instanceof KeyboardEvent && event.isComposing)) return;
    event.stopPropagation();
    if (this.voice?.active()) return void this.voice.cancel();
    this.toggleEditor();
  }

  protected onDraftKeydown(event: KeyboardEvent): void {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
    if (this.expanded() && !event.metaKey && !event.ctrlKey) return;
    event.preventDefault();
    void this.send();
  }

  protected async send(): Promise<void> {
    if (!this.canSend()) return;
    const draft = this.draft();
    const route = this.route();
    const images = this.images();
    if (!(await this.store.post(draft, route, images))) return;
    // Keep edits and attachments added while the request was in flight.
    this.images.update((current) => current.filter((image) => !images.includes(image)));
    if (this.draft() === draft) {
      this.draft.set('');
      if (this.expanded() && !this.images().length) this.toggleEditor();
      if (this.route() === route) this.route.set('lead');
    }
  }

  protected async pick(input: HTMLInputElement): Promise<void> {
    await this.addImages(Array.from(input.files ?? []));
    input.value = '';
  }

  protected async paste(event: ClipboardEvent): Promise<void> {
    if (this.route() !== 'lead') return;
    const files = Array.from(event.clipboardData?.files ?? []).filter((file) => RoomView.TYPES.has(file.type));
    if (!files.length) return;
    event.preventDefault();
    await this.addImages(files);
  }

  protected removeImage(index: number): void {
    this.images.update((images) => images.filter((_, i) => i !== index));
  }

  private async addImages(files: readonly File[]): Promise<void> {
    const accepted = files.filter((file) => RoomView.TYPES.has(file.type)).slice(0, this.imageSlots());
    if (!accepted.length) return;
    this.readingImages.update((count) => count + accepted.length);
    try {
      const read = await Promise.all(accepted.map((file) => this.read(file)));
      this.images.update((images) => [...images, ...read.filter((image): image is RoomImage => !!image)]);
    } finally {
      this.readingImages.update((count) => count - accepted.length);
    }
  }

  private read(file: File): Promise<RoomImage | undefined> {
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = String(reader.result ?? '');
        const data = result.slice(result.indexOf(',') + 1);
        resolve(data && data.length <= 10_000_000 ? { mimeType: file.type as RoomImage['mimeType'], data } : undefined);
      };
      reader.onerror = () => resolve(undefined);
      reader.readAsDataURL(file);
    });
  }

  protected async approve(taskId: string): Promise<void> {
    await this.store.loadWorkers();
    const ready = this.store.workers().filter((worker) => worker.ready);
    if (this.store.workers().length <= 1 || (ready.length <= 1 && ready[0]?.local)) {
      await this.store.act(taskId, 'approve', ready[0]?.environmentId);
      return;
    }
    this.choosing.set(taskId);
  }

  protected async runOn(taskId: string, environmentId: string): Promise<void> {
    this.choosing.set(undefined);
    await this.store.act(taskId, 'approve', environmentId);
  }
}

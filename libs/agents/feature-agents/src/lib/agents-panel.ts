import { Language, TranslocoPipe } from '@pi-kit/i18n';
import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { AgentsStore } from '@pi-kit/agents/data';
import { cloudWorkbenchHost } from '@pi-kit/api';
import {
  agentAllowedTools,
  agentContextPercent,
  agentDurationMs,
  agentStateKey,
  agentTokens,
  splitAgents,
} from '@pi-kit/agents/util';
import { ClockStore, UiStore } from '@pi-kit/data-access';
import { PkIcon, PkRunRing, PkTip } from '@pi-kit/design-system';
import { ThreadsStore } from '@pi-kit/threads/api';
import { compactNumber, formatCost, formatDuration } from '@pi-kit/ui';
import type { AgentAnswer, AgentQuestion, BgAgent } from '@pi-kit/protocol';
import { AgentTranscript } from './agent-transcript';

/**
 * The Agents panel, a right-side panel per thread next to Artifacts: the agents at work with what they do right now, History
 * with how each ended, its duration, spend and report; open a transcript, message an agent (steer or follow-up), stop it, delete it.
 * An agent's open question is answered here too, whether it asked the user or the main agent (then the user overrides), and its last
 * answer shows who gave it, with Override sending the user's own answer as a steer. The list comes from the store, which the status channel
 * keeps current. An agent at work is a card (doc/docs/design-system.md, "Agent card"): who it is, what it does now, its tags and numbers,
 * with icon actions (open, stop); a finished one is a History row that opens to its report. The open view is the agent's transcript under
 * its context (what it does now, the facts, the brief, the tools its permission allows) with the message box below.
 */
@Component({
  selector: 'pk-agents-panel',
  providers: [AgentsStore],
  imports: [AgentTranscript, NgTemplateOutlet, PkIcon, PkRunRing, PkTip, TranslocoPipe],
  host: { class: 'pk-panel', '[attr.aria-label]': "i18n.t('agents.agentsPanel.agents')" },
  template: `
    @if (opened(); as agent) {
      <div class="pk-bar pk-agent-bar">
        <button
          type="button"
          class="btn btn-ghost btn-sm btn-square"
          [attr.aria-label]="'agents.agentsPanel.back' | transloco"
          [pkTip]="'agents.agentsPanel.back' | transloco"
          (click)="store.openTranscript(undefined)"
        >
          <pk-icon name="chevron-left" size="16" />
        </button>
        <span class="pk-agent-tile" [class.run]="working(agent)" [class.attn]="needsYou(agent)" aria-hidden="true">{{
          initials(agent.name)
        }}</span>
        <span class="who">
          <span class="name" [title]="agent.name">{{ agent.name }}</span>
          <span class="role" [title]="agent.role">{{ agent.role }}</span>
        </span>
        @if (canManage && (agent.status === 'active' || agent.status === 'blocked')) {
          <button
            type="button"
            class="btn btn-ghost btn-sm btn-square"
            data-testid="agent-stop"
            [pkTip]="'agents.agentsPanel.stopAgent' | transloco: { value1: agent.name }"
            [attr.aria-label]="'agents.agentsPanel.stopAgent' | transloco: { value1: agent.name }"
            (click)="store.stop(agent.id)"
          >
            <pk-icon name="square" size="16" />
          </button>
        }
        <button
          type="button"
          class="btn btn-ghost btn-sm btn-square"
          [attr.aria-label]="'agents.agentsPanel.closeAgents' | transloco"
          (click)="bus.closePanel()"
        >
          <pk-icon name="close" size="16" />
        </button>
      </div>
    } @else {
      <div class="pk-bar gap-2">
        <span class="font-medium">{{ 'agents.agentsPanel.agents' | transloco }}</span>
        @if (active().length) {
          <span class="chip">{{ active().length }}</span>
        }
        <button
          type="button"
          class="btn btn-ghost btn-sm btn-square ml-auto"
          [attr.aria-label]="'agents.agentsPanel.closeAgents' | transloco"
          (click)="bus.closePanel()"
        >
          <pk-icon name="close" size="16" />
        </button>
      </div>
    }
    @if (store.error(); as error) {
      <div class="alert alert-error t-sm mx-3 my-2" role="alert">{{ error }}</div>
    }
    @if (opened(); as agent) {
      <section
        class="pk-agent-context"
        data-testid="agent-context"
        [attr.aria-label]="'agents.agentsPanel.context' | transloco"
      >
        <ng-container *ngTemplateOutlet="now; context: { $implicit: agent }" />
        @if (agent.status === 'blocked') {
          <ng-container *ngTemplateOutlet="held; context: { $implicit: agent }" />
        }
        <dl class="facts" data-testid="agent-meta">
          <div>
            <dt>{{ 'agents.agentsPanel.runningTime' | transloco }}</dt>
            <dd data-testid="agent-took">{{ took(agent) }}</dd>
          </div>
          <div>
            <dt>{{ 'agents.agentsPanel.turns' | transloco }}</dt>
            <dd data-testid="agent-turns">{{ agent.turns }}</dd>
          </div>
          <div>
            <dt>{{ 'agents.agentsPanel.spend' | transloco }}</dt>
            <dd data-testid="agent-cost">{{ cost(agent) }}</dd>
          </div>
          <div class="span2" [pkTip]="tokensTip(agent)">
            <dt>{{ 'agents.agentsPanel.tokens' | transloco }}</dt>
            <dd data-testid="agent-tokens">{{ tokensLine(agent) }}</dd>
          </div>
          <div>
            <dt>{{ 'agents.agentsPanel.permission' | transloco }}</dt>
            <dd>
              <span class="pk-agent-access" [attr.data-permission]="agent.permission" data-testid="agent-permission">
                <pk-icon [name]="accessIcon(agent)" size="12" />{{ agent.permission }}
              </span>
            </dd>
          </div>
          <div>
            <dt>{{ 'agents.agentsPanel.runtime' | transloco }}</dt>
            <dd [pkTip]="'agents.agentsPanel.piDurableTip' | transloco" data-testid="agent-runtime">pi-durable</dd>
          </div>
          @if (agent.model) {
            <div class="span2">
              <dt>{{ 'agents.agentsPanel.model' | transloco }}</dt>
              <dd class="mono" [title]="agent.model">{{ agent.model }}</dd>
            </div>
          }
        </dl>
        <div class="brief" [class.open]="briefOpen()">
          <div class="label">
            <span>{{ 'agents.agentsPanel.brief' | transloco }}</span>
            <button type="button" class="link" [attr.aria-expanded]="briefOpen()" (click)="briefOpen.set(!briefOpen())">
              {{ (briefOpen() ? 'agents.agentsPanel.showLess' : 'agents.agentsPanel.showAll') | transloco }}
            </button>
          </div>
          <p data-testid="agent-brief">{{ agent.brief }}</p>
        </div>
        <div class="tools" data-testid="agent-allowed">
          <span class="label">{{ 'agents.agentsPanel.allowed' | transloco }}</span>
          @for (tool of allowed(agent); track tool) {
            <span class="tool">{{ tool }}</span>
          }
        </div>
      </section>
      <pk-agent-transcript [agent]="agent" [readOnly]="!canManage" />
    } @else {
      <div class="pk-agents-list">
        <section>
          @if (active().length) {
            <h3 class="pk-agents-head">{{ 'agents.agentsPanel.active' | transloco }}</h3>
          } @else if (!history().length && store.loading()) {
            <span class="loading loading-spinner loading-sm" role="status"></span>
          } @else if (!history().length && !store.error()) {
            <p class="t-sm muted">{{ 'agents.agentsPanel.noAgentsYet' | transloco }}</p>
          }
          <ul data-testid="agents-active">
            @for (agent of active(); track agent.id) {
              <li class="pk-agent-card" [class.attn]="needsYou(agent)" [attr.data-agent]="agent.id">
                <div class="head">
                  <span
                    class="pk-agent-tile"
                    [class.run]="working(agent)"
                    [class.attn]="needsYou(agent)"
                    aria-hidden="true"
                    >{{ initials(agent.name) }}</span
                  >
                  <span class="who">
                    <span class="name" [title]="agent.name">{{ agent.name }}</span>
                    <span class="role" [title]="agent.role">{{ agent.role }}</span>
                  </span>
                  <span class="time" data-testid="agent-took" [pkTip]="'agents.agentsPanel.runningTime' | transloco">{{
                    took(agent)
                  }}</span>
                  <div class="actions">
                    <button
                      type="button"
                      class="btn btn-ghost btn-xs btn-square"
                      data-testid="agent-open"
                      [pkTip]="'agents.agentsPanel.openAgent' | transloco: { value1: agent.name }"
                      [attr.aria-label]="'agents.agentsPanel.openAgent' | transloco: { value1: agent.name }"
                      (click)="store.openTranscript(agent.id)"
                    >
                      <pk-icon name="eye" size="16" />
                    </button>
                    @if (canManage) {
                      <button
                        type="button"
                        class="btn btn-ghost btn-xs btn-square"
                        data-testid="agent-stop"
                        [pkTip]="'agents.agentsPanel.stopAgent' | transloco: { value1: agent.name }"
                        [attr.aria-label]="'agents.agentsPanel.stopAgent' | transloco: { value1: agent.name }"
                        (click)="store.stop(agent.id)"
                      >
                        <pk-icon name="square" size="16" />
                      </button>
                    }
                  </div>
                </div>
                @if (agent.status === 'blocked') {
                  <ng-container *ngTemplateOutlet="held; context: { $implicit: agent }" />
                }
                @if (agent.question; as q) {
                  <div class="pk-agent-ask" data-testid="agent-question">
                    @if (agent.status === 'blocked') {
                      <span class="k">{{ 'agents.agentsPanel.question' | transloco }}</span>
                    } @else {
                      <span class="k" data-testid="agent-state">{{ state(agent) }}</span>
                    }
                    <p class="text">{{ q.text }}</p>
                    @if (q.note) {
                      <p class="note">{{ 'agents.agentsPanel.forwardedNote' | transloco: { value1: q.note } }}</p>
                    }
                    @if (canManage) {
                      @if (q.choices) {
                        <div class="choices">
                          @for (choice of q.choices; track choice) {
                            <button type="button" class="choice" (click)="store.answer(agent.id, q.id, choice)">
                              {{ choice }}
                            </button>
                          }
                        </div>
                      } @else {
                        <form class="reply" (submit)="answerQuestion($event, agent, q)">
                          <input
                            class="input input-sm"
                            name="text"
                            [attr.aria-label]="'agents.agentsPanel.answerPlaceholder' | transloco"
                            [placeholder]="'agents.agentsPanel.answerPlaceholder' | transloco"
                          />
                          <button type="submit" class="btn btn-sm btn-primary">
                            {{
                              (q.kind === 'user' ? 'agents.agentsPanel.answer' : 'agents.agentsPanel.override')
                                | transloco
                            }}
                          </button>
                        </form>
                      }
                      <button type="button" class="dismiss" (click)="store.answer(agent.id, q.id, 'cancelled')">
                        {{ 'agents.agentsPanel.dismiss' | transloco }}
                      </button>
                    }
                  </div>
                } @else if (agent.status !== 'blocked') {
                  <ng-container *ngTemplateOutlet="now; context: { $implicit: agent }" />
                }
                <div class="tags">
                  <span
                    class="pk-agent-access"
                    [attr.data-permission]="agent.permission"
                    data-testid="agent-permission"
                    [pkTip]="'agents.agentsPanel.permission' | transloco"
                  >
                    <pk-icon [name]="accessIcon(agent)" size="12" />{{ agent.permission }}
                  </span>
                  @if (agent.model) {
                    <span class="pk-agent-model" [title]="agent.model">{{ shortModel(agent.model) }}</span>
                  }
                </div>
                <dl class="stats" data-testid="agent-meta">
                  <div>
                    <dt class="sr-only">{{ 'agents.agentsPanel.turns' | transloco }}</dt>
                    <dd data-testid="agent-turns">
                      {{ 'agents.agentsPanel.turnsCount' | transloco: { value1: agent.turns } }}
                    </dd>
                  </div>
                  <div [pkTip]="tokensTip(agent)">
                    <dt class="sr-only">{{ 'agents.agentsPanel.tokens' | transloco }}</dt>
                    <dd data-testid="agent-tokens">{{ tokensLine(agent) }}</dd>
                  </div>
                  <div>
                    <dt class="sr-only">{{ 'agents.agentsPanel.spend' | transloco }}</dt>
                    <dd data-testid="agent-cost">{{ cost(agent) }}</dd>
                  </div>
                  @if (contextPercent(agent); as percent) {
                    <div class="end">
                      <dt class="sr-only">{{ 'agents.agentsPanel.context' | transloco }}</dt>
                      <dd>{{ 'agents.agentsPanel.contextPercent' | transloco: { value1: percent } }}</dd>
                    </div>
                  }
                </dl>
                @if (contextPercent(agent); as percent) {
                  <div class="pk-agent-gauge" aria-hidden="true"><i [style.width.%]="percent"></i></div>
                }
                @if (agent.answered; as answered) {
                  <p class="answered" data-testid="agent-answered">{{ answeredLine(answered) }}</p>
                  @if (canManage && answered.by === 'main') {
                    <form class="reply" (submit)="override($event, agent, answered)" data-testid="agent-override">
                      <input
                        class="input input-sm"
                        name="text"
                        [attr.aria-label]="'agents.agentsPanel.overridePlaceholder' | transloco"
                        [placeholder]="'agents.agentsPanel.overridePlaceholder' | transloco"
                      />
                      <button type="submit" class="btn btn-sm">{{ 'agents.agentsPanel.override' | transloco }}</button>
                    </form>
                  }
                }
              </li>
            }
          </ul>
        </section>
        @if (history().length) {
          <section>
            <h3 class="pk-agents-head">
              {{ 'agents.agentsPanel.history' | transloco }} <span class="count">{{ history().length }}</span>
            </h3>
            <ul data-testid="agents-history">
              @for (agent of history(); track agent.id) {
                <li class="pk-agent-past" [class.open]="expanded().has(agent.id)" [attr.data-agent]="agent.id">
                  <div class="head">
                    <ng-container *ngTemplateOutlet="ended; context: { $implicit: agent }" />
                    <button
                      type="button"
                      class="fold"
                      [attr.aria-expanded]="expanded().has(agent.id)"
                      [attr.aria-label]="'agents.agentsPanel.openAgent' | transloco: { value1: agent.name }"
                      (click)="toggle(agent.id)"
                    >
                      <span class="who">
                        <span class="name">{{ agent.name }}</span>
                        @if (!expanded().has(agent.id) && agent.report) {
                          <span class="role" data-testid="agent-report">{{ agent.report }}</span>
                        } @else {
                          <span class="role">{{ agent.role }}</span>
                        }
                      </span>
                    </button>
                    <span class="end">
                      <span data-testid="agent-took" [pkTip]="'agents.agentsPanel.runningTime' | transloco">{{
                        took(agent)
                      }}</span>
                      <span data-testid="agent-cost">{{ cost(agent) }}</span>
                    </span>
                    <div class="actions" [class.reveal-on-hover]="canManage">
                      <button
                        type="button"
                        class="btn btn-ghost btn-xs btn-square"
                        data-testid="agent-open"
                        [pkTip]="'agents.agentsPanel.openAgent' | transloco: { value1: agent.name }"
                        [attr.aria-label]="'agents.agentsPanel.openAgent' | transloco: { value1: agent.name }"
                        (click)="store.openTranscript(agent.id)"
                      >
                        <pk-icon name="eye" size="16" />
                      </button>
                      @if (canManage) {
                        <button
                          type="button"
                          class="btn btn-ghost btn-xs btn-square"
                          data-testid="agent-delete"
                          [pkTip]="'agents.agentsPanel.deleteAgent' | transloco: { value1: agent.name }"
                          [attr.aria-label]="'agents.agentsPanel.deleteAgent' | transloco: { value1: agent.name }"
                          (click)="store.remove(agent.id)"
                        >
                          <pk-icon name="trash" size="16" />
                        </button>
                      }
                    </div>
                  </div>
                  @if (expanded().has(agent.id)) {
                    <div class="more">
                      <div class="tags">
                        <span
                          class="pk-agent-access"
                          [attr.data-permission]="agent.permission"
                          data-testid="agent-permission"
                        >
                          <pk-icon [name]="accessIcon(agent)" size="12" />{{ agent.permission }}
                        </span>
                        @if (agent.model) {
                          <span class="pk-agent-model" [title]="agent.model">{{ shortModel(agent.model) }}</span>
                        }
                      </div>
                      <dl class="stats" data-testid="agent-meta">
                        <div>
                          <dt class="sr-only">{{ 'agents.agentsPanel.turns' | transloco }}</dt>
                          <dd data-testid="agent-turns">
                            {{ 'agents.agentsPanel.turnsCount' | transloco: { value1: agent.turns } }}
                          </dd>
                        </div>
                        <div [pkTip]="tokensTip(agent)">
                          <dt class="sr-only">{{ 'agents.agentsPanel.tokens' | transloco }}</dt>
                          <dd data-testid="agent-tokens">{{ tokensLine(agent) }}</dd>
                        </div>
                      </dl>
                      @if (agent.report) {
                        <p class="report" data-testid="agent-report">{{ agent.report }}</p>
                      }
                    </div>
                  }
                </li>
              }
            </ul>
          </section>
        }
      </div>
    }

    <ng-template #now let-agent>
      <div class="pk-agent-now" [class.idle]="!working(agent)">
        @if (working(agent)) {
          <pk-run-ring
            data-testid="agent-state"
            [percent]="contextPercent(agent)"
            [running]="true"
            [label]="runningLabel(agent)"
            [pkTip]="runningLabel(agent)"
            [size]="14"
          />
          <span class="lbl">{{ 'agents.agentsPanel.running' | transloco }}</span>
          @if (agent.activity === 'tool' && agent.tool) {
            <code [title]="agent.tool">{{ agent.tool }}</code>
          }
        } @else if (agent.status === 'active') {
          <span class="dot" aria-hidden="true"></span>
          <span class="lbl" data-testid="agent-state">{{ state(agent) }}</span>
        } @else {
          <ng-container *ngTemplateOutlet="ended; context: { $implicit: agent }" />
          <span class="lbl">{{ state(agent) }}</span>
        }
      </div>
    </ng-template>
    <ng-template #ended let-agent>
      <span
        class="pk-agent-state"
        [attr.data-status]="agent.status"
        role="img"
        data-testid="agent-state"
        [class.ok]="agent.status === 'done'"
        [class.bad]="agent.status === 'failed'"
        [class.off]="agent.status === 'stopped' || agent.status === 'blocked'"
        [attr.aria-label]="state(agent)"
        [pkTip]="state(agent)"
      >
        <pk-icon [name]="agent.status === 'done' ? 'check' : agent.status === 'failed' ? 'close' : 'stop'" size="12" />
      </span>
    </ng-template>
    <ng-template #held let-agent>
      <div class="pk-agent-ask held" role="status" data-testid="agent-held">
        <span class="k" data-testid="agent-state">{{ state(agent) }}</span>
        <p class="hint">
          {{
            (agent.blocked === 'cleanup'
              ? 'agents.agentsPanel.heldCleanupHint'
              : 'agents.agentsPanel.heldCrashLoopHint'
            ) | transloco
          }}
        </p>
        @if (canManage) {
          <button
            type="button"
            class="btn btn-sm btn-warning self-start"
            data-testid="agent-resume"
            (click)="store.resume(agent.id)"
          >
            {{
              (agent.blocked === 'cleanup' ? 'agents.agentsPanel.discardAndResume' : 'agents.agentsPanel.resume')
                | transloco
            }}
          </button>
        }
      </div>
    </ng-template>
  `,
})
export class AgentsPanel {
  protected readonly i18n = inject(Language);
  protected readonly canManage = !cloudWorkbenchHost();
  protected readonly bus = inject(UiStore);
  protected readonly store = inject(AgentsStore);
  private readonly threads = inject(ThreadsStore);
  private readonly clock = inject(ClockStore);
  private readonly lists = computed(() => splitAgents(this.store.agents()));
  protected readonly active = computed(() => this.lists().active);
  protected readonly history = computed(() => this.lists().history);
  protected readonly opened = computed(() => this.store.agents().find((agent) => agent.id === this.store.open()));
  /** History cards the person opened: a folded card is its header and one line of its report. */
  protected readonly expanded = signal<ReadonlySet<string>>(new Set());
  protected readonly briefOpen = signal(false);
  private readonly closeBrief = effect(() => {
    this.store.open();
    untracked(() => this.briefOpen.set(false));
  });
  protected toggle(id: string): void {
    this.expanded.update((set) => {
      const next = new Set(set);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  constructor() {
    effect(() => {
      const threadId = this.threads.selectedId();
      untracked(() => this.store.watch(threadId));
    });
  }

  protected state(agent: BgAgent): string {
    const { key, value } = agentStateKey(agent);
    const text = value && key === 'held' ? this.i18n.t(`agents.agentsPanel.${value}`) : value;
    return this.i18n.t(`agents.agentsPanel.${key}`, text !== undefined ? { value1: text } : undefined);
  }

  protected working(agent: BgAgent): boolean {
    return agent.status === 'active' && agent.activity !== 'idle' && !agent.question;
  }

  protected needsYou(agent: BgAgent): boolean {
    return !!agent.question || agent.status === 'blocked';
  }

  protected initials(name: string): string {
    const parts = name.split(/[\s_-]+/).filter(Boolean);
    const letters = parts.length > 1 ? parts[0][0] + parts[1][0] : name.slice(0, 2);
    return letters.toUpperCase();
  }

  protected shortModel(model: string): string {
    const id = model.split('/').pop() ?? model;
    return id.replace(/\.gguf$/i, '').replace(/[-_.](?:it[-_])?(?:UD[-_])?(?:I?Q\d|BF16|F16)[\w.-]*$/i, '') || id;
  }

  protected accessIcon(agent: BgAgent): 'eye' | 'pencil-small' | 'worktree' {
    return agent.permission === 'edit' ? 'pencil-small' : agent.permission === 'isolated' ? 'worktree' : 'eye';
  }

  /** How full the running agent's context is, when pi knows its window. */
  protected contextPercent(agent: BgAgent): number | null {
    return agentContextPercent(agent);
  }

  /** "running bash · context 23% full" or "running · 12.3k tokens of context": the ring's name and tooltip. */
  protected runningLabel(agent: BgAgent): string {
    const percent = agentContextPercent(agent);
    if (percent !== null)
      return this.i18n.t('agents.agentsPanel.runningContext', { value1: this.state(agent), value2: percent });
    if (agent.context)
      return this.i18n.t('agents.agentsPanel.runningTokens', {
        value1: this.state(agent),
        value2: compactNumber(agent.context.tokens),
      });
    return this.state(agent);
  }

  protected took(agent: BgAgent): string {
    return formatDuration(agentDurationMs(agent, this.clock.now()));
  }

  protected cost(agent: BgAgent): string {
    return formatCost(agent.cost);
  }

  /** "12.3k in · 1.2k out" */
  protected tokensLine(agent: BgAgent): string {
    const t = agentTokens(agent.tokens);
    return this.i18n.t('agents.agentsPanel.tokensLine', { value1: t.input, value2: t.output });
  }

  protected tokensTip(agent: BgAgent): string {
    const t = agentTokens(agent.tokens);
    return this.i18n.t('agents.agentsPanel.tokensTip', { value1: t.input, value2: t.output, value3: t.cached });
  }

  /** The tools the agent's permission allows: what a follow-up can ask of it. */
  protected allowed(agent: BgAgent): string[] {
    return agentAllowedTools(agent.permission).map((tool) =>
      tool === 'bash-read-only' ? this.i18n.t('agents.agentsPanel.bashReadOnly') : tool,
    );
  }

  /** "answered by main agent: …", "answered by you: …", or how the question ended without an answer. */
  protected answeredLine(answered: AgentAnswer): string {
    const key =
      answered.by === 'main'
        ? 'answeredByMain'
        : answered.by === 'user'
          ? 'answeredByUser'
          : answered.by === 'default'
            ? 'answeredByDefault'
            : 'notAnswered';
    return this.i18n.t(`agents.agentsPanel.${key}`, { value1: answered.text ?? answered.question });
  }

  protected answerQuestion(event: Event, agent: BgAgent, question: AgentQuestion): void {
    event.preventDefault();
    const text = String(new FormData(event.target as HTMLFormElement).get('text') ?? '').trim();
    if (!text) return;
    (event.target as HTMLFormElement).reset();
    void this.store.answer(agent.id, question.id, text);
  }

  /** Override: the user's own answer to a question the main agent answered, sent to the agent as a steer. */
  protected override(event: Event, agent: BgAgent, answered: AgentAnswer): void {
    event.preventDefault();
    const text = String(new FormData(event.target as HTMLFormElement).get('text') ?? '').trim();
    if (!text) return;
    (event.target as HTMLFormElement).reset();
    void this.store.message(
      agent.id,
      this.i18n.t('agents.agentsPanel.overrideSent', { value1: answered.question, value2: text }),
      'steer',
    );
  }
}

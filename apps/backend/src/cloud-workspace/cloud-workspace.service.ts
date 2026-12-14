import { CloudAcpSession } from '../cloud-host/cloud-acp-session';
import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { existsSync, lstatSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { mkdir, readFile, realpath, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import {
  RemoteProviderSchema,
  RemoteWorkspaceProjectSchema,
  type RemoteTeamPolicy,
  type RemoteWorkspaceCheck,
  type RemoteWorkspaceReceipt,
  type RemoteWorkspaceSession,
  type WorkspaceCloneInput,
} from '@pi-kit/remote-protocol';
import * as z from 'zod';
import type { BackendConfig } from '../app/config';
import { CONFIG } from '../app/config.token';
import { ThreadsRepository } from '../db/threads.repository';
import { loadPi } from '../pi/load-pi';
import { localAddress } from '../pi/model-providers';
import { createModelRuntime } from '../pi/model-runtime';
import { PiConfigService } from '../pi/pi-config.service';
import { ResourcesService } from '../pi/resources.service';
import { RunPolicyScope } from '../pi/run-policy';
import { CloudLink } from '../cloud-host/cloud-link';
import { CloudRunPolicy } from '../cloud-host/cloud-run-policy';
import { CloudSkills } from '../cloud-host/cloud-skills.service';
import { TrustService } from '../pi/trust.service';
import { ThreadsService } from '../threads/threads.service';
import { WorkspaceCheckoutService } from './workspace-checkout.service';

const ModelsFileSchema = z.object({
  providers: z.record(z.string(), z.object({ baseUrl: z.string().optional() })).optional(),
});

@Injectable()
export class CloudWorkspaceService {
  static readonly maxLocalProviders = 32;
  private readonly creating = new Map<string, Promise<RemoteWorkspaceReceipt>>();

  constructor(
    @Inject(CONFIG) private readonly config: Pick<BackendConfig, 'dataDir' | 'defaultCwd' | 'agentDir'>,
    @Inject(CloudLink) private readonly link: Pick<CloudLink, 'current'>,
    private readonly threads: ThreadsService,
    private readonly rows: ThreadsRepository,
    private readonly trust: TrustService,
    private readonly pi: PiConfigService,
    private readonly resources: ResourcesService,
    private readonly checkouts: WorkspaceCheckoutService,
    private readonly skills: CloudSkills,
    private readonly policies: CloudRunPolicy,
  ) {}

  private get configured(): string[] {
    return [...new Set(this.link.current.workspace?.projects ?? [])]
      .filter((name) => RemoteWorkspaceProjectSchema.safeParse(name).success)
      .slice(0, 16);
  }

  private get projectRegistry(): string {
    const registry = join(this.config.dataDir, 'cloud-projects');
    const { workspaceRoot } = this.link.current;
    return workspaceRoot ? join(registry, basename(workspaceRoot)) : registry;
  }

  private async root(): Promise<string> {
    const { workspaceRoot } = this.link.current;
    const root = workspaceRoot ?? this.config.defaultCwd;
    if (workspaceRoot) await mkdir(root, { recursive: true, mode: 0o700 });
    return realpath(root);
  }

  private approvedProjects(): string[] {
    const registered = existsSync(this.projectRegistry) ? readdirSync(this.projectRegistry) : [];
    return [
      ...new Set([
        ...this.configured,
        ...registered.filter((name) => RemoteWorkspaceProjectSchema.safeParse(name).success),
      ]),
    ].slice(0, 16);
  }

  async addProject(project: string, empty?: true): Promise<void> {
    const root = await this.root();
    const destination = join(root, project);
    const approved = this.approvedProjects();
    if (!approved.includes(project)) {
      if (approved.length >= 16) throw new ConflictException('This workspace already has 16 projects.');
      if (lstatSync(destination, { throwIfNoEntry: false }))
        throw new ConflictException('That directory already exists. Choose a different project name.');
      mkdirSync(this.projectRegistry, { recursive: true, mode: 0o700 });
      writeFileSync(join(this.projectRegistry, project), '', { flag: 'wx', mode: 0o600 });
    }
    if (!empty) return;
    if (this.checkouts.pendingProject() === project)
      throw new ConflictException('Wait for the current checkout to finish.');
    const existing = lstatSync(destination, { throwIfNoEntry: false });
    if (!existing) mkdirSync(destination, { mode: 0o700 });
    else if (!existing.isDirectory()) throw new ConflictException('That directory is unavailable.');
  }

  async setup() {
    const root = await this.root();
    const slots = await Promise.all(
      this.approvedProjects().map(async (project) => ({
        project,
        available: await this.checkouts.available(join(root, project)),
        ready: !!(await this.path(root, project)),
      })),
    );
    return {
      canConfigure: true as const,
      canAddProjects: true as const,
      canCreateEmptyProjects: true as const,
      projects: slots.filter(({ ready }) => ready).map(({ project }) => project),
      cloneProjects: slots.filter(({ available }) => available).map(({ project }) => project),
      cloneOrigin: this.checkouts.gitOrigin(),
      cloningProject: this.checkouts.pendingProject(),
      canSetUpLocalModels: true as const,
      localProviders: await this.localProviders(),
      acpAgents: this.policies.agents(this.config.dataDir),
    };
  }

  private async localProviders(): Promise<string[]> {
    const { agentDir } = this.config;
    if (this.policies.localModelsDisabled || !agentDir) return [];
    try {
      const { providers } = ModelsFileSchema.parse(JSON.parse(await readFile(join(agentDir, 'models.json'), 'utf8')));
      return Object.entries(providers ?? {})
        .filter(([id, { baseUrl }]) => RemoteProviderSchema.safeParse(id).success && !!localAddress(baseUrl))
        .map(([id]) => id)
        .slice(0, CloudWorkspaceService.maxLocalProviders);
    } catch {
      return [];
    }
  }

  async clone(input: WorkspaceCloneInput, origin?: string) {
    if (!this.approvedProjects().includes(input.project))
      throw new NotFoundException('The project is not approved on this workspace.');
    return this.checkouts.start(await this.root(), input, origin);
  }

  async check(project: string, policy: RemoteTeamPolicy, agentId?: string): Promise<RemoteWorkspaceCheck> {
    return this.checkProject(await this.requireProject(project), policy, agentId);
  }

  async trustProject(project: string): Promise<void> {
    await this.trust.decide(await this.requireProject(project), 'remember');
  }

  create(input: RemoteWorkspaceSession, policy: RemoteTeamPolicy): Promise<RemoteWorkspaceReceipt> {
    const pending = this.creating.get(input.operationId);
    if (pending) return pending;
    const creation = this.createOnce(input, policy).finally(() => this.creating.delete(input.operationId));
    this.creating.set(input.operationId, creation);
    return creation;
  }

  private async createOnce(input: RemoteWorkspaceSession, policy: RemoteTeamPolicy): Promise<RemoteWorkspaceReceipt> {
    const cwd = await this.requireProject(input.project);
    const existing = await this.rows.get(input.operationId);
    if (existing) {
      if ((existing.harness?.kind === 'acp' ? existing.harness.agentId : undefined) !== input.agentId)
        throw new ConflictException('This session uses another engine.');
      if (existing.cwd !== cwd) throw new ConflictException('This session belongs to another project.');
      return { thread: existing.id, title: input.title };
    }
    const check = await this.checkProject(cwd, policy, input.agentId);
    if (check.issues.length) throw new ConflictException(check.issues[0]);
    const { agentId, operationId: id } = input;
    const thread = agentId
      ? await this.policies.run(policy, async () => {
          CloudAcpSession.bind(this.config.dataDir, id, cwd, agentId);
          return this.threads.create(cwd, input.title, undefined, undefined, { id, harness: { kind: 'acp', agentId } });
        })
      : await this.threads.create(cwd, input.title, undefined, undefined, { id });
    return { thread: thread.id, title: input.title };
  }

  private async path(root: string, project: string): Promise<string | undefined> {
    const path = join(root, project);
    const canonical = await realpath(path).catch(() => undefined);
    return canonical === path && (await stat(path).catch(() => undefined))?.isDirectory() ? path : undefined;
  }

  private async requireProject(project: string): Promise<string> {
    const path = this.approvedProjects().includes(project) ? await this.path(await this.root(), project) : undefined;
    if (!path) throw new NotFoundException('The project is no longer available on this workspace.');
    return path;
  }

  private async checkProject(cwd: string, policy: RemoteTeamPolicy, agentId?: string): Promise<RemoteWorkspaceCheck> {
    if ((await this.trust.state(cwd)).status !== 'trusted')
      return { model: null, issues: ['Ask the workspace administrator to review and trust this project.'] };

    if (agentId) {
      const agent =
        policy.acpAllowed &&
        !policy.requiredSkills.length &&
        !policy.skillInstalls?.length &&
        this.policies.agents(this.config.dataDir).find((agent) => agent.id === agentId);
      if (!agent || !(await this.trust.allowsExternalAgent(cwd)))
        throw new ConflictException('This agent is unavailable on the selected project.');
      return { model: agent.name, issues: [] };
    }
    const issues: string[] = [];
    const { defaultProvider: provider, defaultModel: model } = await this.pi.settings(cwd);
    if (!provider || !model) {
      issues.push('Set a default model in the workspace configuration.');
    } else {
      const runtime = await createModelRuntime(await loadPi());
      const entry = runtime.getModel(provider, model);
      if (!entry) {
        issues.push('The configured default model is unavailable on this workspace.');
      } else {
        const local = !!localAddress(entry.baseUrl);
        const credential = RunPolicyScope.credential(this.policies.credentials(policy), provider, local);
        if (!credential)
          issues.push(
            local
              ? 'The team has turned local models off. Choose another default model.'
              : 'Add a team credential for the workspace’s default model provider.',
          );
        else if (
          !(await runtime.getAuth(entry, credential === 'policy' ? { apiKey: policy.keys[provider] } : {}))?.auth.apiKey
        )
          issues.push('Configure a credential for the workspace’s default model.');
      }
    }
    const installs = policy.skillInstalls ?? [];
    for (const install of installs) {
      if (!(await this.skills.installed(install)))
        issues.push(`Waiting for the managed installation of “${install.name}”.`);
    }
    const localSkills = policy.requiredSkills.filter((name) => !installs.some((install) => install.name === name));
    if (localSkills.length) {
      const { items, errors } = await this.resources.overview(cwd);
      if (errors.length) issues.push('The workspace could not check its installed skills.');
      for (const name of localSkills) {
        if (!items.some((item) => item.type === 'skills' && item.enabled && item.name === name))
          issues.push(`Install or enable the required skill “${name}” on this workspace.`);
      }
    }
    return { model: provider && model ? `${provider}/${model}`.slice(0, 200) : null, issues };
  }
}

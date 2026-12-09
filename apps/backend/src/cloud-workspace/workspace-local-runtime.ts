import { ConflictException, Inject, Injectable, RequestTimeoutException } from '@nestjs/common';
import type { LocalRuntimeJob } from '@pi-kit/protocol';
import type {
  WorkspaceLocalJob,
  WorkspaceLocalRuntime as LocalRuntimeView,
  WorkspaceLocalUnsupported,
  WorkspaceSettingsInput,
  WorkspaceSettingsResult,
} from '@pi-kit/remote-protocol';
import { CloudLink } from '../cloud-host/cloud-link';
import { LocalHardwareService } from '../setup/local-hardware.service';
import { LocalModelCatalogService } from '../setup/local-model-catalog.service';
import { LocalRuntimeService } from '../setup/local-runtime.service';

type LocalRuntimeInput = Exclude<
  Extract<WorkspaceSettingsInput, { action: `local${string}` }>,
  { action: 'localServerTest' | 'localServerSave' }
>;

@Injectable()
export class WorkspaceLocalRuntime {
  static readonly startWaitMs = 1500;
  static readonly catalogWaitMs = 20_000;
  static readonly maxModels = 100;
  static readonly maxCandidates = 24;
  private static readonly INSTALL_REFUSALS: Record<NonNullable<WorkspaceLocalUnsupported['install']>, string> = {
    container: 'This workspace runs in a container. Add llama-swap to its image instead.',
    platform: 'Guided installation needs macOS or Linux.',
    'homebrew-missing': 'Install Homebrew on this computer first.',
  };

  constructor(
    @Inject(CloudLink) private readonly link: Pick<CloudLink, 'current'>,
    private readonly runtime: LocalRuntimeService,
    private readonly catalog: LocalModelCatalogService,
    private readonly hardware: LocalHardwareService,
  ) {}

  private static async within<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
    work.catch(() => undefined);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const elapsed = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), ms);
    });
    return Promise.race([work, elapsed]).finally(() => clearTimeout(timer));
  }

  private static job(job: LocalRuntimeJob): WorkspaceLocalJob {
    const { action } = job;
    return {
      id: job.id.slice(0, 64),
      kind: job.kind,
      state: job.state,
      detail: job.detail.slice(0, 300),
      startedAt: job.startedAt,
      ...(job.finishedAt !== undefined ? { finishedAt: job.finishedAt } : {}),
      ...(job.receivedBytes !== undefined ? { receivedBytes: job.receivedBytes } : {}),
      ...(job.totalBytes !== undefined ? { totalBytes: job.totalBytes } : {}),
      ...(job.error ? { error: job.error.slice(0, 500) } : {}),
      log: job.logs.slice(-12).map((line) => line.slice(0, 300)),
      canRetry: (job.state === 'failed' || job.state === 'cancelled') && !!action,
      ...(action?.kind === 'install' ? { tools: action.tools } : {}),
      ...(action?.kind === 'download'
        ? {
            download: {
              repository: action.candidate.repository.slice(0, 200),
              file: action.candidate.file.slice(0, 500),
              bytes: action.candidate.bytes,
            },
          }
        : {}),
    };
  }

  async execute(input: LocalRuntimeInput): Promise<WorkspaceSettingsResult> {
    switch (input.action) {
      case 'localRuntimeStatus':
        return this.status();
      case 'localRuntimeHardware': {
        const { platform, arch, cpu, cores, ramBytes, freeRamBytes, diskFreeBytes, acceleration } =
          await this.runtime.detect();
        return {
          kind: 'localHardware',
          platform: platform.slice(0, 32),
          arch: arch.slice(0, 32),
          cpu: cpu.slice(0, 200),
          cores,
          ramBytes,
          freeRamBytes,
          diskFreeBytes,
          acceleration: { ...acceleration, name: acceleration.name.slice(0, 200) },
        };
      }
      case 'localRuntimeModels': {
        const [{ models }, { engine }] = await Promise.all([this.runtime.detect(), this.runtime.status()]);
        const registered = new Set(engine?.modelIds);
        return {
          kind: 'localModels',
          models: models.slice(0, WorkspaceLocalRuntime.maxModels).map(({ id, file, bytes, source }) => ({
            id,
            file: file.slice(0, 300),
            bytes,
            ...(source ? { source: source.slice(0, 500) } : {}),
            registered: registered.has(id),
          })),
        };
      }
      case 'localRuntimeCatalog': {
        const found = await WorkspaceLocalRuntime.within(
          this.catalog.search(input.query, input.contextTokens),
          WorkspaceLocalRuntime.catalogWaitMs,
        );
        if (!found) throw new RequestTimeoutException('The model catalogue did not answer in time. Search again.');
        return {
          kind: 'localCatalog',
          models: found.models
            .slice(0, WorkspaceLocalRuntime.maxCandidates)
            .map(({ id, repository, file, bytes, license, source, downloads, estimate }) => ({
              id,
              repository: repository.slice(0, 200),
              file: file.slice(0, 500),
              bytes,
              license: license.slice(0, 200),
              source: source.slice(0, 300),
              downloads,
              estimate: { ...estimate, explanation: estimate.explanation.slice(0, 400) },
            })),
          notes: found.notes.slice(0, 8).map((note) => note.slice(0, 300)),
        };
      }
      case 'localRuntimeInstall': {
        const { install } = (await this.status()).unsupported;
        if (install) throw new ConflictException(WorkspaceLocalRuntime.INSTALL_REFUSALS[install]);
        await this.runtime.install(input.tools);
        return this.status();
      }
      case 'localRuntimeDownload':
        await this.runtime.download(input.selection);
        return this.status();
      case 'localRuntimeRetry':
        await this.runtime.retry();
        return this.status();
      case 'localRuntimeDismiss':
        await this.runtime.dismiss();
        return this.status();
      case 'localRuntimeCancel':
        await this.runtime.cancel();
        return this.status();
      case 'localRuntimeStart':
        await WorkspaceLocalRuntime.within(this.runtime.startManaged({}), WorkspaceLocalRuntime.startWaitMs);
        return this.status();
      case 'localRuntimeStop':
        await this.runtime.stopManaged();
        return this.status();
      case 'localRuntimeRemoveModel': {
        const { removedBytes, storage } = await this.runtime.removeModel(input.modelId);
        return { kind: 'localModelRemoved', removedBytes, freeBytes: storage.freeBytes };
      }
    }
  }

  private async status(): Promise<LocalRuntimeView> {
    await this.runtime.refreshManaged();
    const [{ engine, job, error, managed }, tools] = await Promise.all([this.runtime.status(), this.hardware.engine()]);
    const configured = !!engine?.configPath;
    const unsupported: WorkspaceLocalUnsupported = {
      ...(tools.installable
        ? {}
        : {
            install: !this.link.current.workspaceRoot
              ? 'container'
              : tools.platform === 'darwin' || tools.platform === 'linux'
                ? 'homebrew-missing'
                : 'platform',
          }),
      ...(configured ? {} : { download: 'config-missing' }),
      ...(!tools.llamaSwap ? { start: 'engine-missing' } : configured ? {} : { start: 'config-missing' }),
    };
    return {
      kind: 'localRuntime',
      engine: { llamaSwap: tools.llamaSwap, llamaServer: tools.llamaServer },
      unsupported,
      managed: {
        state: managed?.state ?? 'stopped',
        listen: (managed?.listen ?? '').slice(0, 100),
        canStart: !!managed?.canStart,
        ...(managed?.reason ? { reason: managed.reason.slice(0, 300) } : {}),
        ...(managed?.error ? { error: managed.error.slice(0, 500) } : {}),
      },
      ...(job ? { job: WorkspaceLocalRuntime.job(job) } : {}),
      ...(error ? { error: error.slice(0, 300) } : {}),
    };
  }
}

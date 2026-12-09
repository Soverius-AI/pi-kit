import { DatePipe } from '@angular/common';
import { Component, computed, inject, input, linkedSignal, output, signal } from '@angular/core';
import { Language, TranslocoPipe } from '@pi-kit/i18n';
import type { CloudMessage } from '@pi-kit/remote-cloud-http';
import { RunnerEnrollmentInput, type RunnerGrant, type RunnerPoolCredentials } from '@pi-kit/remote-protocol';
import type { RunnerGroupRecord } from '@pi-kit/remote-runners/data';
import { CloudDialog, CloudTextPipe } from '@pi-kit/remote-ui';
import { RunnerForm } from './runner-form';

export type RunnerEnrollmentGrant = RunnerGrant & { platform: RunnerEnrollmentInput['platform'] };

@Component({
  selector: 'pk-runner-enrollment',
  imports: [CloudDialog, CloudTextPipe, DatePipe, TranslocoPipe],
  templateUrl: './runner-enrollment.html',
})
export class RunnerEnrollment {
  readonly group = input.required<RunnerGroupRecord>();
  readonly origin = input.required<string>();
  readonly grant = input<RunnerEnrollmentGrant | null>(null);
  readonly pool = input<RunnerPoolCredentials | null>(null);
  readonly busy = input(false);
  readonly problem = input<CloudMessage | null>(null);
  readonly submitted = output<RunnerEnrollmentInput>();
  readonly poolRequested = output();
  readonly dismissed = output();
  protected readonly locale = inject(Language).locale;
  protected readonly invalid = signal<CloudMessage | null>(null);
  protected readonly credentialStatus = linkedSignal<unknown, CloudMessage | null>({
    source: () => [this.grant(), this.pool()],
    computation: () => null,
  });
  protected readonly heading = computed(() =>
    this.group().mode === 'kubernetes'
      ? 'cloud.runners.pool.title'
      : this.grant()
        ? 'cloud.runners.enroll.yourRunner'
        : 'cloud.runners.enroll.machine',
  );
  protected readonly setup = computed(() => {
    const platform = this.grant()?.platform;
    const start = platform === 'linux' ? 'pi-kit runner service install' : 'pi-kit runner run';
    const image =
      platform === 'win32'
        ? "$env:PI_KIT_RUNNER_EXECUTOR_IMAGE = 'YOUR_RUNNER_IMAGE'"
        : 'export PI_KIT_RUNNER_EXECUTOR_IMAGE=YOUR_RUNNER_IMAGE';
    return `pi-kit runner enroll --url ${this.origin()}\n${image}\n${start}`;
  });

  protected submit(event: SubmitEvent): void {
    const fields = RunnerForm.fields(event);
    if (!fields) return;
    const enrollment = RunnerEnrollmentInput.safeParse({
      name: RunnerForm.text(fields, 'name'),
      platform: RunnerForm.text(fields, 'platform'),
      arch: RunnerForm.text(fields, 'arch'),
      labels: RunnerForm.entries(fields, 'labels'),
    });
    this.invalid.set(enrollment.success ? null : { key: 'cloud.runners.enroll.invalid' });
    if (enrollment.success) this.submitted.emit(enrollment.data);
  }

  protected async copyCredential(value: string, copied: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(value);
      this.credentialStatus.set({ key: copied });
    } catch {
      this.credentialStatus.set({ key: 'cloud.runners.credentials.clipboardFailed' });
    }
  }
}

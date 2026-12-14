import { ForbiddenException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { cloudAcpSelection } from '@pi-kit/service-host';
import { join } from 'node:path';
import { RunPolicyScope } from '../pi/run-policy';

/** Only a Cloud-created agent session can receive new prompts from that enrollment.
 * Keep the binding out of user-editable thread metadata and the project tree. */
export class CloudAcpSession {
  private static file(dir: string, id: string) {
    return join(dir, 'cloud-acp-sessions', createHash('sha256').update(id).digest('hex'));
  }
  static bind(dir: string, id: string, cwd: string, agent: string): void {
    const host = RunPolicyScope.current()?.cloudAgent?.(dir, agent);
    if (!host) throw new ForbiddenException('Cloud agent access is disabled.');
    mkdirSync(join(dir, 'cloud-acp-sessions'), { recursive: true, mode: 0o700 });
    try {
      writeFileSync(this.file(dir, id), JSON.stringify({ host, cwd, agent }), { mode: 0o600, flag: 'wx' });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      this.require(dir, id, cwd, agent);
    }
  }
  static async enabled(dir: string, id: string, cwd: string, agent: string): Promise<boolean> {
    try {
      const saved = JSON.parse(await readFile(this.file(dir, id), 'utf8'));
      if (saved.agent !== agent || saved.cwd !== cwd || !saved.host) return false;
      return (
        cloudAcpSelection(dir, saved.host).some((a) => a.id === agent && a.enabled) ||
        !!process.env['PI_KIT_CLOUD_ACP_AGENTS']?.split(',').some((v) => v.trim() === agent)
      );
    } catch {
      return false;
    }
  }
  static require(dir: string, id: string, cwd: string, agent: string): void {
    const host = RunPolicyScope.current()?.cloudAgent?.(dir, agent);
    if (host) {
      try {
        if (
          realpathSync(cwd) === cwd &&
          readFileSync(this.file(dir, id), 'utf8') === JSON.stringify({ host, cwd, agent })
        )
          return;
      } catch {
        /* An unknown, moved or unbound session must stay local. */
      }
    }
    throw new ForbiddenException('This agent session is unavailable through Cloud.');
  }
}

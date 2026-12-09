import { NotFoundException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { CloudLink } from '../cloud-host/cloud-link';
import { DesktopBridge } from '../desktop/desktop-bridge';
import { CloudWorkspaceEnabledGuard } from './cloud-workspace-enabled.guard';

describe('CloudWorkspaceEnabledGuard', () => {
  it('opens the workspace routes while the computer has a Cloud workspace and hides them after unlink', () => {
    const link = new CloudLink({}, new DesktopBridge());
    const guard = new CloudWorkspaceEnabledGuard(link);
    expect(() => guard.canActivate()).toThrow(NotFoundException);
    link.replace({
      host: { origin: 'https://cloud.example.test', id: 'host', key: 'k'.repeat(43) },
      workspace: { projects: [] },
      workspaceRoot: '/data/cloud-workspaces/host',
    });
    expect(guard.canActivate()).toBe(true);
    link.replace({});
    expect(() => guard.canActivate()).toThrow(NotFoundException);
  });
});

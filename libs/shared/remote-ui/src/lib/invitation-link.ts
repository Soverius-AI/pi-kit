import { parseCloudOrigin, RemoteTeamInviteTokenSchema } from '@pi-kit/remote-protocol';

export type CloudInvitationAddress = { origin: string; token: string };

export class CloudInvitationLink {
  private static readonly key = 'pi-kit.cloud.invitation';

  static parse(value: string): CloudInvitationAddress | undefined {
    if (value.length > 2048) return;
    try {
      const url = new URL(value.trim());
      const origin = parseCloudOrigin(url.origin);
      const tokens = new URLSearchParams(url.hash.slice(1)).getAll('invite');
      if (!origin || url.username || url.password || url.pathname !== '/' || url.search || tokens.length !== 1) return;
      const parsed = RemoteTeamInviteTokenSchema.safeParse({ token: tokens[0] });
      return parsed.success ? { origin, token: parsed.data.token } : undefined;
    } catch {
      return undefined;
    }
  }

  static format({ origin, token }: CloudInvitationAddress): string {
    return origin + '/#' + new URLSearchParams({ invite: token });
  }

  static take(fragment: string | null): string | null {
    const received = new URLSearchParams(fragment ?? '').get('invite');
    if (received !== null) {
      const parsed = RemoteTeamInviteTokenSchema.safeParse({ token: received });
      if (!parsed.success) {
        this.clear();
        return null;
      }
      this.remember(parsed.data.token);
      return parsed.data.token;
    }

    try {
      const parsed = RemoteTeamInviteTokenSchema.safeParse({ token: sessionStorage.getItem(this.key) });
      return parsed.success ? parsed.data.token : null;
    } catch {
      return null;
    }
  }

  static remember(token: string): void {
    try {
      sessionStorage.setItem(this.key, token);
    } catch {
      return;
    }
  }

  static clear(): void {
    try {
      sessionStorage.removeItem(this.key);
    } catch {
      return;
    }
  }
}

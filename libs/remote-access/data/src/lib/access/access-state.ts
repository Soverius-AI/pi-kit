import type { CloudMessage } from '@pi-kit/remote-cloud-http';

export interface RemoteMobileConnection {
  mode: 'mobile';
  origin: string;
  session: { expiresAt: number; token: string; renewUntil?: number };
}

export type RemoteConnection =
  | { mode: 'browser'; origin: string; session: { expiresAt: number; token?: never } }
  | { mode: 'paired'; origin: string; session: { expiresAt: number; token: string } }
  | RemoteMobileConnection;

export const initialAccess = {
  connecting: false,
  error: null as CloudMessage | null,
  browserSignInUrl: '',
  browserOrigin: '',
  browserRegistrationUrl: '',
  accountSecurityUrl: '',
  connection: null as RemoteConnection | null,
  expired: false,
  restoring: false,
  unreachable: false,
  signingIn: false,
  signingOut: false,
  switchAccount: false,
};

export class AccessPolicy {
  static readonly hostedCloud = 'https://cloud.pi-kit.dev';
  static readonly renewalCheckMs = 5000;
  static readonly signInProblems: ReadonlyMap<string, string> = new Map([
    ['denied', 'cloud.access.signIn.denied'],
    ['email-required', 'cloud.access.signIn.emailRequired'],
    ['email-in-use', 'cloud.access.signIn.emailInUse'],
    ['unavailable', 'cloud.access.signIn.unavailable'],
  ]);
}

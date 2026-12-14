import type { CloudMessage } from '@pi-kit/remote-cloud-http';
import { CloudOrigin, type AccountDeletionResult } from '@pi-kit/remote-protocol';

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
  privacyUrl: '',
  connection: null as RemoteConnection | null,
  expired: false,
  accountDeleted: null as AccountDeletionResult['identity'] | null,
  restoring: false,
  unreachable: false,
  signingIn: false,
  signingOut: false,
  switchAccount: false,
};

export class AccessPolicy {
  static readonly hostedCloud = CloudOrigin.hosted;
  static readonly renewalCheckMs = 5000;
  static readonly signInProblems: ReadonlyMap<string, string> = new Map([
    ['denied', 'cloud.access.signIn.denied'],
    ['email-required', 'cloud.access.signIn.emailRequired'],
    ['email-in-use', 'cloud.access.signIn.emailInUse'],
    ['account-deleted', 'cloud.access.signIn.accountDeleted'],
    ['unavailable', 'cloud.access.signIn.unavailable'],
  ]);
}

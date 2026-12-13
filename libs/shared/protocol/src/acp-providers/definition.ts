import type { ProviderMark } from '../provider-marks';

/** A Transloco key for setup copy; it is rendered with `{ name }`. */
export type AcpSetupText = `settings.providersSection.${string}`;

/** One line of the Settings › Providers setup panel: a translated sentence, or a fixed command the user copies to a terminal. */
export type AcpSetupStep =
  { readonly kind: 'text'; readonly text: AcpSetupText } | { readonly kind: 'command'; readonly command: string };

/**
 * A built-in local ACP agent. Everything here is fixed in code: a thread selects a definition by `id`, and commands,
 * arguments and paths never come from request data or the UI.
 */
export interface AcpProviderDefinition {
  /** Stable: thread harnesses persist it as `agentId`. */
  readonly id: string;
  readonly name: string;
  /** A bare file name, resolved only in host install folders (`.exe` is added on Windows). */
  readonly executable: string;
  readonly args: readonly string[];
  /** The host environment variable that may name the absolute executable path instead (`PI_KIT_…`). */
  readonly pathVariable: string;
  readonly icon: ProviderMark;
  /** Installation and sign-in, in order. The `pathVariable` hint follows on its own. */
  readonly setup: readonly AcpSetupStep[];
}

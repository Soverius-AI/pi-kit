import { InjectionToken, type Signal, type Type } from '@angular/core';

/** The renderer supplies the same dictation controls and recording session as chat. */
export interface RoomVoice {
  readonly button: Type<unknown>;
  readonly hint: Type<unknown>;
  readonly active: Signal<boolean>;
  bindComposer(target: (text: string, send: boolean) => void | Promise<void>): () => void;
  cancel(): Promise<void>;
}
export const ROOM_VOICE = new InjectionToken<RoomVoice>('ROOM_VOICE');

export const ROOM_LEAD_CONTROLS = new InjectionToken<() => Promise<Type<unknown>>>('ROOM_LEAD_CONTROLS');
export const ROOM_PROSE = new InjectionToken<() => Promise<Type<unknown>>>('ROOM_PROSE');
/** Draws an MCP App the lead opened; inputs `threadId`, `ownerId`, `app`, `id` and `send`. */
export const ROOM_MCP_APP = new InjectionToken<() => Promise<Type<unknown>>>('ROOM_MCP_APP');
/** Draws one question the way a thread does; input `request` (a pi dialog), outputs `answered` and `dismissed`. */
export const ROOM_DIALOG = new InjectionToken<() => Promise<Type<unknown>>>('ROOM_DIALOG');

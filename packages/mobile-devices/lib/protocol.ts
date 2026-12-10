export type MobileDevicePlatform = 'ios' | 'android';
export type MobileDeviceStatus = 'booted' | 'shutdown' | 'unknown';

export interface MobileDevice {
  id: string;
  name: string;
  platform: MobileDevicePlatform;
  status: MobileDeviceStatus;
  osVersion?: string;
}

export type MobileDeviceKeyModifier = 'ctrl' | 'shift' | 'alt' | 'meta';

export type MobileDeviceInput =
  | { kind: 'touch'; phase: 'start' | 'move' | 'end'; x: number; y: number; afterMs?: number }
  | { kind: 'touch'; phase: 'cancel' }
  | { kind: 'text'; text: string }
  | { kind: 'key'; code: string; modifiers?: MobileDeviceKeyModifier[] }
  | { kind: 'button'; name: string }
  | { kind: 'posture'; id: string }
  | { kind: 'hinge'; angle: number }
  | { kind: 'rotate'; direction: 'clockwise' | 'counterclockwise' };

export interface MobileDevicePosture {
  id: string;
  label: string;
}

export type MobileDeviceRotation = 0 | 90 | 180 | 270;

export interface MobileDevicePostures {
  postures: MobileDevicePosture[];
  current: string | null;
  rotation: MobileDeviceRotation;
  angle: number | null;
}

export interface MobileDeviceBezel {
  image: string;
  width: number;
  height: number;
  screen: { x: number; y: number; width: number; height: number };
  radii: number[];
  basis: number | null;
}

export class MobileDevicePose {
  static readonly NONE: MobileDevicePostures = { postures: [], current: null, rotation: 0, angle: null };
}

export type MobileDeviceCodec = 'h264' | 'jpeg';

export interface MobileDeviceFrame {
  deviceId: string;
  sequence: number;
  codec: MobileDeviceCodec;
  keyframe: boolean;
  capturedAt: number;
  data: Uint8Array;
}

export interface MobileDeviceBoot {
  cold: boolean;
}

export interface MobileDeviceElement {
  role: string;
  label: string;
  identifier?: string;
  placeholder?: string;
  enabled: boolean;
  focused: boolean;
  checked: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
}

export type MobileDeviceScreenshotFormat = 'png' | 'jpeg';

export interface MobileDeviceScreenshot {
  mime: 'image/png' | 'image/jpeg';
  data: Uint8Array;
}

export type MobileDevicesErrorCode = 'unavailable' | 'not-found' | 'invalid' | 'refused' | 'timeout' | 'failed';

export class MobileDevicesError extends Error {
  constructor(
    readonly code: MobileDevicesErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'MobileDevicesError';
  }

  static from(error: unknown, fallback: MobileDevicesErrorCode = 'failed'): MobileDevicesError {
    if (error instanceof MobileDevicesError) return error;
    return new MobileDevicesError(fallback, error instanceof Error ? error.message : String(error), { cause: error });
  }
}

export interface SidecarConfig {
  runtime: string;
  dataDir: string;
  platforms?: MobileDevicePlatform[];
  devices?: string[];
}

export type SidecarRequest =
  | { op: 'list' }
  | { op: 'boot'; deviceId: string }
  | { op: 'release'; deviceId: string }
  | { op: 'keyframe'; deviceId: string }
  | { op: 'input'; deviceId: string; events: MobileDeviceInput[] }
  | { op: 'screenshot'; deviceId: string; format: MobileDeviceScreenshotFormat }
  | { op: 'launch'; deviceId: string; app: string }
  | { op: 'elements'; deviceId: string }
  | { op: 'stop' };

export interface SidecarResults {
  list: MobileDevice[];
  boot: MobileDeviceBoot;
  release: null;
  keyframe: boolean;
  input: null;
  screenshot: MobileDeviceScreenshot;
  launch: null;
  elements: MobileDeviceElement[];
  stop: null;
}

export type SidecarCall = SidecarRequest & { id: number };

export type SidecarMessage =
  | { type: 'ready'; platforms: MobileDevicePlatform[] }
  | { type: 'reply'; id: number; ok: true; value: unknown }
  | { type: 'reply'; id: number; ok: false; code: MobileDevicesErrorCode; message: string }
  | { type: 'frame'; frame: MobileDeviceFrame }
  | { type: 'postures'; deviceId: string; postures: MobileDevicePostures }
  | { type: 'bezel'; deviceId: string; bezel: MobileDeviceBezel }
  | { type: 'ended'; deviceId: string; reason: string }
  | { type: 'fatal'; message: string };

export class SidecarEnvironment {
  static readonly CONFIG = 'PI_KIT_MOBILE_DEVICES_CONFIG';

  static encode(config: SidecarConfig): string {
    return JSON.stringify(config);
  }

  static decode(env: NodeJS.ProcessEnv): SidecarConfig {
    const raw = env[SidecarEnvironment.CONFIG];
    if (!raw) throw new MobileDevicesError('invalid', `${SidecarEnvironment.CONFIG} is not set.`);
    const value = JSON.parse(raw) as Partial<SidecarConfig>;
    if (typeof value.runtime !== 'string' || typeof value.dataDir !== 'string')
      throw new MobileDevicesError('invalid', 'The sidecar configuration needs runtime and dataDir.');
    return {
      runtime: value.runtime,
      dataDir: value.dataDir,
      ...(Array.isArray(value.platforms) ? { platforms: value.platforms } : {}),
      ...(Array.isArray(value.devices) ? { devices: value.devices } : {}),
    };
  }
}

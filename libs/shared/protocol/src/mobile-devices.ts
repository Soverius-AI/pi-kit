import { z } from 'zod';

export const MOBILE_DEVICE_FLAT_ANGLE = 180;
export const MOBILE_DEVICE_MAX_PACE_MS = 1000;
export const MOBILE_DEVICE_MAX_BATCH = 240;
export const MOBILE_DEVICE_MAX_BEZEL_CHARS = 4_000_000;

export const MobileDevicePlatformSchema = z.enum(['ios', 'android']).meta({ id: 'MobileDevicePlatform' });
export type MobileDevicePlatform = z.infer<typeof MobileDevicePlatformSchema>;

export const MobileDevicesRequirementSchema = z
  .enum(['mac', 'apple-silicon', 'xcode', 'android-sdk', 'verified-system'])
  .meta({ id: 'MobileDevicesRequirement' });
export type MobileDevicesRequirement = z.infer<typeof MobileDevicesRequirementSchema>;

export const MobileDevicesSupportSchema = z
  .object({
    supported: z.boolean(),
    missing: z.array(MobileDevicesRequirementSchema),
  })
  .meta({ id: 'MobileDevicesSupport' });
export type MobileDevicesSupport = z.infer<typeof MobileDevicesSupportSchema>;

export const MobileDevicesRuntimeSchema = z
  .object({
    status: z.enum(['missing', 'installing', 'ready', 'failed']),
    done: z.number().int().nonnegative(),
    total: z.number().int().nonnegative(),
    error: z.string().nullable(),
  })
  .meta({ id: 'MobileDevicesRuntime' });
export type MobileDevicesRuntimeState = z.infer<typeof MobileDevicesRuntimeSchema>;

export const MobileDevicesStateSchema = z
  .object({
    installed: z.boolean(),
    enabled: z.boolean(),
    shareWithPeers: z.boolean(),
    platform: z.string(),
    runtime: MobileDevicesRuntimeSchema,
    support: z.object({ ios: MobileDevicesSupportSchema, android: MobileDevicesSupportSchema }),
    running: z.boolean(),
  })
  .meta({ id: 'MobileDevicesState' });
export type MobileDevicesState = z.infer<typeof MobileDevicesStateSchema>;

export const SetMobileDevicesSchema = z
  .object({ enabled: z.boolean().optional(), shareWithPeers: z.boolean().optional() })
  .meta({ id: 'SetMobileDevices' });
export type SetMobileDevices = z.infer<typeof SetMobileDevicesSchema>;

export const MobileDeviceDriverSchema = z.enum(['person', 'agent']).meta({ id: 'MobileDeviceDriver' });
export type MobileDeviceDriver = z.infer<typeof MobileDeviceDriverSchema> | null;

export const MobileDeviceSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    platform: MobileDevicePlatformSchema,
    status: z.enum(['booted', 'shutdown', 'unknown']),
    osVersion: z.string().optional(),
    held: z.boolean(),
    driver: MobileDeviceDriverSchema.nullable(),
  })
  .meta({ id: 'MobileDevice' });
export type MobileDevice = z.infer<typeof MobileDeviceSchema>;

export const MobileDeviceBootSchema = z
  .object({
    cold: z.boolean(),
  })
  .meta({ id: 'MobileDeviceBoot' });
export type MobileDeviceBoot = z.infer<typeof MobileDeviceBootSchema>;

export const MobileDevicePostureSchema = z
  .object({ id: z.string(), label: z.string() })
  .meta({ id: 'MobileDevicePosture' });
export type MobileDevicePosture = z.infer<typeof MobileDevicePostureSchema>;

export const MobileDeviceRotationSchema = z
  .union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)])
  .meta({ id: 'MobileDeviceRotation' });
export type MobileDeviceRotation = z.infer<typeof MobileDeviceRotationSchema>;

const HingeAngle = z.number().min(0).max(MOBILE_DEVICE_FLAT_ANGLE);

export const MobileDevicePosturesSchema = z
  .object({
    postures: z.array(MobileDevicePostureSchema),
    current: z.string().nullable(),
    rotation: MobileDeviceRotationSchema,
    angle: HingeAngle.nullable(),
  })
  .meta({ id: 'MobileDevicePostures' });
export type MobileDevicePostures = z.infer<typeof MobileDevicePosturesSchema>;

const BezelLength = z.number().positive();
const BezelOffset = z.number().min(0);

export const MobileDeviceBezelSchema = z
  .object({
    image: z.string().min(1).max(MOBILE_DEVICE_MAX_BEZEL_CHARS),
    width: BezelLength,
    height: BezelLength,
    screen: z.object({ x: BezelOffset, y: BezelOffset, width: BezelLength, height: BezelLength }),
    radii: z.array(BezelOffset).length(4),
    basis: BezelLength.nullable(),
  })
  .meta({ id: 'MobileDeviceBezel' });
export type MobileDeviceBezel = z.infer<typeof MobileDeviceBezelSchema>;

export const MobileDeviceVideoFrameSchema = z
  .object({
    sequence: z.number().int().positive(),
    codec: z.enum(['h264', 'jpeg']),
    keyframe: z.boolean(),
    capturedAt: z.number(),
    data: z.string(),
  })
  .meta({ id: 'MobileDeviceVideoFrame' });
export type MobileDeviceVideoFrame = z.infer<typeof MobileDeviceVideoFrameSchema>;

const Fraction = z.number().min(0).max(1);
const KeyModifiers = z.array(z.enum(['ctrl', 'shift', 'alt', 'meta']));

export const MobileDeviceInputSchema = z
  .discriminatedUnion('kind', [
    z.object({
      kind: z.literal('touch'),
      phase: z.enum(['start', 'move', 'end', 'cancel']),
      x: Fraction.optional(),
      y: Fraction.optional(),
      afterMs: z.number().min(0).max(MOBILE_DEVICE_MAX_PACE_MS).optional(),
    }),
    z.object({ kind: z.literal('text'), text: z.string().max(10_000) }),
    z.object({
      kind: z.literal('key'),
      code: z.string().min(1).max(64),
      modifiers: KeyModifiers.optional(),
    }),
    z.object({ kind: z.literal('button'), name: z.string().min(1).max(64) }),
    z.object({ kind: z.literal('posture'), id: z.string().min(1).max(64) }),
    z.object({ kind: z.literal('hinge'), angle: HingeAngle }),
    z.object({ kind: z.literal('rotate'), direction: z.enum(['clockwise', 'counterclockwise']) }),
  ])
  .meta({ id: 'MobileDeviceInput' });
export type MobileDeviceInput = z.infer<typeof MobileDeviceInputSchema>;

export const MobileDeviceInputBatchSchema = z
  .object({ events: z.array(MobileDeviceInputSchema).min(1).max(MOBILE_DEVICE_MAX_BATCH) })
  .meta({ id: 'MobileDeviceInputBatch' });
export type MobileDeviceInputBatch = z.infer<typeof MobileDeviceInputBatchSchema>;

export const MobileDeviceScreenshotSchema = z
  .object({
    mime: z.enum(['image/png', 'image/jpeg']),
    data: z.string(),
  })
  .meta({ id: 'MobileDeviceScreenshot' });
export type MobileDeviceScreenshot = z.infer<typeof MobileDeviceScreenshotSchema>;

export const MobileDeviceStreamEventSchema = z
  .discriminatedUnion('type', [
    z.object({ type: z.literal('ready'), viewer: z.string() }),
    MobileDeviceVideoFrameSchema.extend({ type: z.literal('frame') }),
    z.object({ type: z.literal('driver'), driver: MobileDeviceDriverSchema.nullable() }),
    MobileDevicePosturesSchema.extend({ type: z.literal('postures') }),
    MobileDeviceBezelSchema.extend({ type: z.literal('bezel') }),
    z.object({ type: z.literal('end'), reason: z.string() }),
  ])
  .meta({ id: 'MobileDeviceStreamEvent' });
export type MobileDeviceStreamEvent = z.infer<typeof MobileDeviceStreamEventSchema>;

export const MobileDeviceAckSchema = z
  .object({ viewer: z.string().min(1).max(64), sequence: z.number().int().nonnegative() })
  .meta({ id: 'MobileDeviceAck' });
export type MobileDeviceAck = z.infer<typeof MobileDeviceAckSchema>;

export const MobileDevicesCallSchema = z.object({
  requestId: z.string().min(1).max(100),
  action: z.enum([
    'list',
    'boot',
    'screenshot',
    'tap',
    'swipe',
    'type',
    'key',
    'button',
    'posture',
    'launch',
    'elements',
    'enable',
    'disable',
    'share',
    'unshare',
    'status',
  ]),
  device: z.string().min(1).max(200).optional(),
  x: Fraction.optional(),
  y: Fraction.optional(),
  toX: Fraction.optional(),
  toY: Fraction.optional(),
  durationMs: z.number().min(50).max(5000).optional(),
  text: z.string().max(10_000).optional(),
  key: z.string().min(1).max(64).optional(),
  modifiers: KeyModifiers.optional(),
  button: z.string().min(1).max(64).optional(),
  posture: z.string().min(1).max(64).optional(),
  app: z.string().min(1).max(200).optional(),
  wait: z.boolean().optional(),
  angle: HingeAngle.optional(),
});
export type MobileDevicesCall = z.infer<typeof MobileDevicesCallSchema>;

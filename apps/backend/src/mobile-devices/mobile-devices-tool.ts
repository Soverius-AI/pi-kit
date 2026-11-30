import { BadRequestException, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import {
  MobileDevicesCallSchema,
  PLUGIN_CHANNELS,
  type MobileDeviceInput,
  type MobileDevicesCall,
  type MobileDevicesState,
} from '@pi-kit/protocol';
import { PiPluginService, type PluginReplyShape } from '../pi/pi-plugin.service';
import {
  MOBILE_DEVICES_MISSING,
  MobileDevicesService,
  type MobileDevicePostureState,
  type MobileDevicesHost,
} from './mobile-devices.service';

type SwitchAction = 'enable' | 'disable' | 'share' | 'unshare' | 'status';
type DeviceAction = Exclude<MobileDevicesCall['action'], SwitchAction | 'list'>;
type InputAction = Exclude<DeviceAction, 'boot' | 'screenshot' | 'posture' | 'launch' | 'elements'>;
type Elements = Awaited<ReturnType<MobileDevicesHost['elements']>>;

interface ToolAnswer {
  text?: string;
  image?: { mime: string; data: string };
}

@Injectable()
export class MobileDevicesTool implements OnModuleInit, OnModuleDestroy {
  private static readonly POLL_MS = 100;
  private static readonly HINGE_SIDES = { shutBelow: 30, openAbove: 90 };
  private static readonly TAP_HOLD_MS = 60;
  private static readonly MAX_ELEMENTS = 200;
  private static readonly SWITCH_KNOB = 0.92;
  private static readonly SWIPE = { durationMs: 300, frameMs: 16, maxSteps: 120 };
  private unregister: (() => void) | undefined;
  posturesWaitMs = 3000;

  constructor(
    private readonly devices: MobileDevicesService,
    private readonly plugins: PiPluginService,
  ) {}

  onModuleInit(): void {
    this.unregister = this.plugins.register([PLUGIN_CHANNELS.mobileDevices], (_threadId, _channel, payload) =>
      this.call(payload),
    );
  }

  onModuleDestroy(): void {
    this.unregister?.();
  }

  async call(payload: unknown): Promise<PluginReplyShape> {
    const parsed = MobileDevicesCallSchema.safeParse(payload);
    const requestId = (payload as { requestId?: unknown } | null)?.requestId;
    if (!parsed.success)
      return {
        requestId: typeof requestId === 'string' ? requestId : '',
        ok: false,
        code: 'invalid',
        error: `Not a mobile-devices request: ${parsed.error.issues[0]?.message ?? 'invalid'}.`,
      };
    try {
      return { requestId: parsed.data.requestId, ok: true, ...(await this.perform(parsed.data)) };
    } catch (error) {
      return {
        requestId: parsed.data.requestId,
        ok: false,
        code: 'failed',
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  private async perform(call: MobileDevicesCall): Promise<ToolAnswer> {
    switch (call.action) {
      case 'enable': {
        const state = await this.devices.set({ enabled: true }, false);
        return { text: this.describe(call.wait ? await this.devices.whenInstalled() : state) };
      }
      case 'disable':
        return { text: this.describe(await this.devices.set({ enabled: false }, false)) };
      case 'share':
        return { text: this.describe(await this.devices.set({ shareWithPeers: true }, false)) };
      case 'unshare':
        return { text: this.describe(await this.devices.set({ shareWithPeers: false }, false)) };
      case 'status':
        return { text: this.describe(await this.devices.state()) };
      case 'list': {
        const devices = await this.devices.list();
        return {
          text:
            devices.length === 0
              ? 'This computer has no simulator or emulator pi-kit can use.'
              : devices
                  .map(
                    (device) =>
                      `${device.id}  ${device.name}  ${device.platform}${device.osVersion ? ` ${device.osVersion}` : ''}  ${device.status}${device.held ? '  (started here)' : ''}`,
                  )
                  .join('\n'),
        };
      }
      default:
        return this.operate(call, call.action);
    }
  }

  private async operate(call: MobileDevicesCall, action: DeviceAction): Promise<ToolAnswer> {
    const deviceId = call.device;
    if (!deviceId) throw new BadRequestException(`\`${action}\` needs \`device\`: an id from \`list\`.`);
    const boot = await this.devices.boot(deviceId);
    if (action === 'boot')
      return { text: boot.cold ? 'The device was off and is started now.' : 'The device is running.' };
    if (action === 'screenshot') {
      const image = await this.devices.operate(deviceId, (host) => host.screenshot(deviceId, 'jpeg'));
      return { image: { mime: image.mime, data: Buffer.from(image.data).toString('base64') } };
    }
    if (action === 'posture') return { text: await this.fold(deviceId, call.posture, call.angle) };
    if (action === 'launch') {
      const app = call.app;
      if (!app)
        throw new BadRequestException('`launch` needs `app`: the bundle id or package name of an installed app.');
      await this.devices.operate(deviceId, (host) => host.launchApp(deviceId, app));
      return { text: `Launched ${app}.` };
    }
    if (action === 'elements')
      return { text: this.listed(await this.devices.operate(deviceId, (host) => host.elements(deviceId))) };
    await this.devices.operateInput(deviceId, this.events(call, action));
    return { text: 'Done.' };
  }

  private listed(elements: Elements): string {
    const named = elements.flatMap((element) => {
      const name = element.label || element.placeholder || element.identifier;
      if (!name) return [];
      const across = element.role === 'switch' ? MobileDevicesTool.SWITCH_KNOB : 0.5;
      const point = `${(element.x + element.width * across).toFixed(3)},${(element.y + element.height / 2).toFixed(3)}`;
      const state = [
        ...(element.role === 'switch' || element.role === 'checkbox' ? [element.checked ? 'on' : 'off'] : []),
        ...(element.enabled ? [] : ['disabled']),
        ...(element.focused ? ['focused'] : []),
      ];
      return [`${element.role} "${name}" ${point}${state.map((word) => ` ${word}`).join('')}`];
    });
    if (named.length === 0) return 'The app shows no element with a name. Take a screenshot instead.';
    const shown = named.slice(0, MobileDevicesTool.MAX_ELEMENTS);
    return [
      `${named.length} elements; each line is role, name and the point to tap (x,y).`,
      ...shown,
      ...(named.length > shown.length ? [`${named.length - shown.length} more are not shown.`] : []),
    ].join('\n');
  }

  private async fold(deviceId: string, posture: string | undefined, angle: number | undefined): Promise<string> {
    await this.until(() => this.devices.postures(deviceId).postures.length > 0);
    const before = this.devices.postures(deviceId);
    if ((posture === undefined && angle === undefined) || before.postures.length === 0) return this.folded(before);
    await this.devices.operateInput(deviceId, [
      ...(posture === undefined ? [] : [{ kind: 'posture' as const, id: posture }]),
      ...(angle === undefined ? [] : [{ kind: 'hinge' as const, angle }]),
    ]);
    if (angle !== undefined && this.crosses(before.angle, angle))
      await this.until(() => this.devices.postures(deviceId).current !== before.current);
    return this.folded(this.devices.postures(deviceId));
  }

  private async until(reached: () => boolean): Promise<void> {
    const deadline = Date.now() + this.posturesWaitMs;
    while (!reached() && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, MobileDevicesTool.POLL_MS));
  }

  private crosses(from: number | null, to: number): boolean {
    const { shutBelow, openAbove } = MobileDevicesTool.HINGE_SIDES;
    if (from === null) return true;
    return !((from <= shutBelow && to <= shutBelow) || (from >= openAbove && to >= openAbove));
  }

  private folded(state: MobileDevicePostureState): string {
    if (state.postures.length === 0) return 'This device does not fold.';
    const now = state.postures.find((posture) => posture.id === state.current);
    return [
      now ? `The device is ${now.label.toLowerCase()} (\`${now.id}\`).` : 'The posture of the device is not known.',
      `Its postures: ${state.postures.map((posture) => `\`${posture.id}\` (${posture.label})`).join(', ')}.`,
      ...(state.angle === null ? [] : [`Its hinge is at ${state.angle} of 180 degrees.`]),
    ].join(' ');
  }

  private events(call: MobileDevicesCall, action: InputAction): MobileDeviceInput[] {
    if (action === 'type') {
      if (call.text === undefined) throw new BadRequestException('`type` needs `text`.');
      return [{ kind: 'text', text: call.text }];
    }
    if (action === 'key') {
      if (!call.key) throw new BadRequestException('`key` needs `key`.');
      return [{ kind: 'key', code: call.key, ...(call.modifiers ? { modifiers: call.modifiers } : {}) }];
    }
    if (action === 'button') {
      if (!call.button) throw new BadRequestException('`button` needs `button`.');
      return [{ kind: 'button', name: call.button }];
    }
    const { x, y } = call;
    if (x === undefined || y === undefined) throw new BadRequestException(`\`${action}\` needs \`x\` and \`y\`.`);
    if (action === 'tap')
      return [
        { kind: 'touch', phase: 'start', x, y },
        { kind: 'touch', phase: 'end', x, y, afterMs: MobileDevicesTool.TAP_HOLD_MS },
      ];
    const { toX, toY } = call;
    if (toX === undefined || toY === undefined) throw new BadRequestException('`swipe` needs `toX` and `toY`.');
    const { durationMs, frameMs, maxSteps } = MobileDevicesTool.SWIPE;
    const duration = call.durationMs ?? durationMs;
    const steps = Math.min(maxSteps, Math.max(2, Math.round(duration / frameMs)));
    const afterMs = duration / steps;
    const moves = Array.from({ length: steps - 1 }, (_unused, index): MobileDeviceInput => {
      const progress = (index + 1) / steps;
      return { kind: 'touch', phase: 'move', x: x + (toX - x) * progress, y: y + (toY - y) * progress, afterMs };
    });
    return [
      { kind: 'touch', phase: 'start', x, y },
      ...moves,
      { kind: 'touch', phase: 'end', x: toX, y: toY, afterMs },
    ];
  }

  private describe(state: MobileDevicesState): string {
    if (!state.installed) return MOBILE_DEVICES_MISSING;
    if (!state.enabled) return 'Mobile devices are off.';
    const runtime =
      state.runtime.status === 'installing'
        ? `installing${state.runtime.total > 0 ? ` (${state.runtime.done}/${state.runtime.total})` : ''}`
        : state.runtime.status === 'failed'
          ? `failed (${state.runtime.error ?? 'unknown'})`
          : state.runtime.status;
    const [ios, android] = [state.support.ios, state.support.android].map((support) =>
      support.supported ? 'available' : `needs ${support.missing.join(', ') || 'a supported system'}`,
    );
    return [
      'Mobile devices are on.',
      `Device runtime: ${runtime}.`,
      `iOS: ${ios}; Android: ${android}.`,
      `Shared with paired devices and instances: ${state.shareWithPeers ? 'yes' : 'no'}.`,
    ].join(' ');
  }
}

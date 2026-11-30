import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';
import { MobileDevicesSettings } from '../dist/host.js';

interface Reply {
  requestId: string;
  ok: boolean;
  error?: string;
  text?: string;
  image?: { mime: string; data: string };
}

type Content = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };

class MobileDevicesExtension {
  private static readonly CHANNEL = 'pi-kit:mobile-devices:call';
  private static readonly TOOL = 'pi_mobile_device';
  private static readonly NO_HOST = 'pi-kit is not here. Mobile devices need pi-kit (the desktop app or its server).';
  private static readonly OFF = 'Mobile devices are off. The person can turn them on with /mobile-devices on.';
  private static readonly GUIDELINE =
    'Use pi_mobile_device to see and operate the iOS Simulators and Android Emulators of this computer. List the devices, boot one, and take a screenshot before you act and after. Positions are fractions of the screen: x and y run from 0 to 1, and 0,0 is the top left. A device that folds has postures: `posture` without `posture` says which, with it folds or unfolds the device, and with `angle` sets how far the hinge is open; the screen and its size change, so take a new screenshot afterwards.';
  private static readonly COMMANDS: Record<string, string> = {
    on: 'enable',
    off: 'disable',
    'share on': 'share',
    'share off': 'unshare',
    status: 'status',
  };
  private readonly settings = new MobileDevicesSettings();
  private registered = false;

  constructor(private readonly pi: ExtensionAPI) {}

  install(): void {
    this.pi.on('session_start', () => {
      this.registered = false;
      if (this.settings.read().enabled) this.registerTool(true);
    });
    this.pi.registerCommand('mobile-devices', {
      description:
        'iOS Simulators and Android Emulators in pi-kit: /mobile-devices on | off | share on | share off | status',
      handler: async (args, ctx) => {
        const word = (args ?? '').trim().replace(/\s+/g, ' ') || 'status';
        const action = MobileDevicesExtension.COMMANDS[word];
        try {
          if (!action) throw new Error('Use /mobile-devices on | off | share on | share off | status.');
          if (
            action === 'enable' &&
            !this.settings.read().enabled &&
            !(await ctx.ui.confirm(
              'Turn on mobile devices?',
              'pi-kit downloads a device runtime (tapflow, about 60 MB) from the npm registry. pi can then start, see and operate the iOS Simulators and Android Emulators of this computer.',
            ))
          )
            return;
          const reply = await this.ask({ action });
          if (!reply.ok) throw new Error(reply.error ?? 'pi-kit could not do that.');
          if (action === 'enable') this.registerTool(true);
          if (action === 'disable' && this.registered) this.registerTool(false);
          ctx.ui.notify(reply.text ?? 'Done.', 'info');
        } catch (error) {
          ctx.ui.notify(error instanceof Error ? error.message : String(error), 'error');
        }
      },
    });
  }

  private registerTool(on: boolean): void {
    this.registered = true;
    this.pi.registerTool({
      name: MobileDevicesExtension.TOOL,
      label: 'Mobile device',
      description:
        'See and operate an iOS Simulator or Android Emulator of this computer: list the devices, boot one, take a screenshot, tap, swipe, type text, press a key or a hardware button, fold or unfold a foldable device.',
      promptGuidelines: [MobileDevicesExtension.GUIDELINE],
      parameters: Type.Object({
        action: Type.Union(
          [
            Type.Literal('list'),
            Type.Literal('boot'),
            Type.Literal('screenshot'),
            Type.Literal('tap'),
            Type.Literal('swipe'),
            Type.Literal('type'),
            Type.Literal('key'),
            Type.Literal('button'),
            Type.Literal('posture'),
          ],
          { description: 'What to do. Everything but `list` needs `device`; `boot` starts the device and its screen.' },
        ),
        device: Type.Optional(Type.String({ description: 'The id of a device from `list`.' })),
        x: Type.Optional(Type.Number({ minimum: 0, maximum: 1, description: '`tap`, `swipe`: where, left to right.' })),
        y: Type.Optional(Type.Number({ minimum: 0, maximum: 1, description: '`tap`, `swipe`: where, top to bottom.' })),
        toX: Type.Optional(Type.Number({ minimum: 0, maximum: 1, description: '`swipe`: where it ends.' })),
        toY: Type.Optional(Type.Number({ minimum: 0, maximum: 1, description: '`swipe`: where it ends.' })),
        durationMs: Type.Optional(
          Type.Number({ minimum: 50, maximum: 5000, description: '`swipe`: how long it takes; 300 when omitted.' }),
        ),
        text: Type.Optional(Type.String({ description: '`type`: the text for the focused field.' })),
        key: Type.Optional(Type.String({ description: '`key`: a key code such as `Enter`, `Backspace` or `KeyA`.' })),
        modifiers: Type.Optional(
          Type.Array(
            Type.Union([Type.Literal('ctrl'), Type.Literal('shift'), Type.Literal('alt'), Type.Literal('meta')]),
            { description: '`key`: the modifiers held with it.' },
          ),
        ),
        button: Type.Optional(Type.String({ description: '`button`: a hardware button such as `home` or `lock`.' })),
        posture: Type.Optional(
          Type.String({
            description:
              '`posture`: the posture a foldable device should take, such as `closed` or `open`. Omit it to read the postures the device has.',
          }),
        ),
        angle: Type.Optional(
          Type.Number({
            minimum: 0,
            maximum: 180,
            description:
              '`posture`: how far the hinge of a foldable device is open, in degrees: 0 is shut, 180 is flat.',
          }),
        ),
      }),
      ...(on ? {} : { exposure: 'hidden' as const }),
      executionMode: 'sequential',
      execute: async (_id, params) => {
        if (!this.settings.read().enabled) throw new Error(MobileDevicesExtension.OFF);
        const reply = await this.ask({ ...(params as Record<string, unknown>) });
        if (!reply.ok) throw new Error(reply.error ?? 'The device did not answer.');
        const content: Content[] = [];
        if (reply.text) content.push({ type: 'text', text: reply.text });
        if (reply.image) content.push({ type: 'image', data: reply.image.data, mimeType: reply.image.mime });
        if (content.length === 0) content.push({ type: 'text', text: 'Done.' });
        return { content, details: { action: (params as { action?: string }).action } };
      },
    });
  }

  private ask(params: Record<string, unknown>): Promise<Reply> {
    const channel = MobileDevicesExtension.CHANNEL;
    const requestId = `mobile-devices-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    return new Promise((resolve, reject) => {
      let accepted = false;
      const offAccepted = this.pi.events.on(`${channel}:accepted`, (data) => {
        if ((data as { requestId?: unknown } | undefined)?.requestId === requestId) accepted = true;
      });
      const offReply = this.pi.events.on(`${channel}:reply`, (data) => {
        const reply = data as Reply | undefined;
        if (!reply || reply.requestId !== requestId) return;
        offReply();
        resolve(reply);
      });
      this.pi.events.emit(channel, { requestId, ...params });
      offAccepted();
      if (accepted) return;
      offReply();
      reject(new Error(MobileDevicesExtension.NO_HOST));
    });
  }
}

export default function (pi: ExtensionAPI) {
  new MobileDevicesExtension(pi).install();
}

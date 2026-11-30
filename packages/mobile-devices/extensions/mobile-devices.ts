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
  private static readonly OFF =
    'Mobile devices are off. Call this tool with the action `enable` first: it asks the person and downloads the device runtime.';
  private static readonly NEEDS_A_PERSON =
    'Mobile devices are off and nobody is here to agree to switching them on. The person can use /mobile-devices on.';
  private static readonly DECLINED = 'The person did not agree to switching mobile devices on.';
  private static readonly CONFIRM_TITLE = 'Turn on mobile devices?';
  private static readonly CONFIRM_TEXT =
    'pi-kit downloads a device runtime (tapflow, about 60 MB) from the npm registry. pi can then start, see and operate the iOS Simulators and Android Emulators of this computer.';
  private static readonly GUIDELINE =
    'Use pi_mobile_device to see and operate the iOS Simulators and Android Emulators of this computer. When it says mobile devices are off, call `enable` once. List the devices, then boot one. To find a control quickly, `launch` the app by its bundle id or package name and read `elements`: each line gives a role, a name and the point to tap, and a switch says whether it is on; the first read of a device takes up to a minute, later ones are fast. Take a `screenshot` when you need to see the picture itself. Positions are fractions of the screen: x and y run from 0 to 1, and 0,0 is the top left. A device that folds has postures: `posture` without `posture` says which, with it folds or unfolds the device, and with `angle` sets how far the hinge is open; the screen and its size change, so read the elements or take a screenshot again afterwards.';
  private static readonly COMMANDS: Record<string, string> = {
    on: 'enable',
    off: 'disable',
    'share on': 'share',
    'share off': 'unshare',
    status: 'status',
  };
  private readonly settings = new MobileDevicesSettings();

  constructor(private readonly pi: ExtensionAPI) {}

  install(): void {
    this.pi.on('session_start', () => this.registerTool());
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
            !(await ctx.ui.confirm(MobileDevicesExtension.CONFIRM_TITLE, MobileDevicesExtension.CONFIRM_TEXT))
          )
            return;
          const reply = await this.ask({ action });
          if (!reply.ok) throw new Error(reply.error ?? 'pi-kit could not do that.');
          ctx.ui.notify(reply.text ?? 'Done.', 'info');
        } catch (error) {
          ctx.ui.notify(error instanceof Error ? error.message : String(error), 'error');
        }
      },
    });
  }

  private registerTool(): void {
    this.pi.registerTool({
      name: MobileDevicesExtension.TOOL,
      label: 'Mobile device',
      description:
        'See and operate an iOS Simulator or Android Emulator of this computer: switch mobile devices on, list the devices, boot one, launch an app, read the elements on screen, take a screenshot, tap, swipe, type text, press a key or a hardware button, fold or unfold a foldable device.',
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
            Type.Literal('launch'),
            Type.Literal('elements'),
            Type.Literal('enable'),
          ],
          {
            description:
              'What to do. `enable` switches mobile devices on when they are off (the person is asked). Everything else but `list` needs `device`; `boot` starts the device and its screen.',
          },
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
        app: Type.Optional(
          Type.String({
            description:
              '`launch`: the bundle id (iOS, such as `com.apple.Preferences`) or package name (Android, such as `com.android.settings`) of an installed app.',
          }),
        ),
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
      executionMode: 'sequential',
      execute: async (_id, params, _signal, _onUpdate, ctx) => {
        const enabling = (params as { action?: string }).action === 'enable';
        const on = this.settings.read().enabled;
        if (!on && !enabling) throw new Error(MobileDevicesExtension.OFF);
        if (!on && !ctx.hasUI) throw new Error(MobileDevicesExtension.NEEDS_A_PERSON);
        if (!on && !(await ctx.ui.confirm(MobileDevicesExtension.CONFIRM_TITLE, MobileDevicesExtension.CONFIRM_TEXT)))
          throw new Error(MobileDevicesExtension.DECLINED);
        const reply = await this.ask({ ...(params as Record<string, unknown>), ...(enabling ? { wait: true } : {}) });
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

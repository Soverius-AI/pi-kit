import {
  ApplicationConfig,
  computed,
  effect,
  inject,
  provideBrowserGlobalErrorListeners,
  untracked,
} from '@angular/core';
import { ARTIFACT_VIEWS, type ArtifactView } from '@pi-kit/artifacts/data';
import { MobileDevicesStore } from '@pi-kit/mobile-devices/api';
import { OpenRoomStore, ROOM_DIALOG, ROOM_LEAD_CONTROLS, ROOM_MCP_APP, ROOM_PROSE } from '@pi-kit/rooms/api';
import { provideCopilotKit, ɵCOPILOTKIT_INSPECTOR_DEVELOPMENT_MODE } from '@copilotkit/angular';
import { provideMCPApps } from '@copilotkit/angular/mcp-apps';
import { BACKEND_CONNECTION, ENTRY_CONNECTION, type BackendConnection } from '@pi-kit/api';
import {
  ChatConnectors,
  ChatTree,
  EMPTY_THREAD_PAGE,
  NEW_THREAD_COMPOSER,
  ThreadReplayAgent,
  TRANSCRIPT_VIEW,
  AGENT_INPUT_VIEW,
} from '@pi-kit/chat/api';
import { Transcript } from '@pi-kit/chat/feature-chat';
import { AgentInputContainer, ThreadModelPicker } from '@pi-kit/chat/feature-composer';
import { piKitA2uiCatalog, PkA2uiLoading, PkRoomMcpApp, provideOpenUiSandbox } from '@pi-kit/chat/feature-genui';
import {
  COPILOT_INSPECTOR_AT_START,
  readInspectorPreference,
  readStorage,
  UiStore,
  ViewPrefs,
} from '@pi-kit/data-access';
import { PK_THINKING_OPEN } from '@pi-kit/design-system';
import { ChangesStore } from '@pi-kit/review/api';
import { GraphStore } from '@pi-kit/session-tree/api';
import { ConnectorsStore, MCP_FALLBACK_THREAD } from '@pi-kit/settings/api';
import { ThreadShell, WorktreeReview } from '@pi-kit/threads/api';
import { provideLanguage, readLanguagePreference } from '@pi-kit/i18n';
import { ShellStore } from './shell.store';

export interface BackendEndpoint {
  /** e.g. `http://127.0.0.1:4300`; no trailing slash. */
  url: string;
  /** Per-launch bearer token; empty in the desktop app, which adds it to requests itself, or when it could not be obtained. */
  token: string;
}

/** The runtime mounted by the backend; the renderer never talks to pi directly. */
export const RUNTIME_PATH = '/api/copilotkit';

export function buildAppConfig(
  backend: BackendEndpoint,
  connection?: BackendConnection,
  inspector = readInspectorPreference(),
  entry?: BackendConnection,
): ApplicationConfig {
  const authorization: Record<string, string> = backend.token ? { Authorization: `Bearer ${backend.token}` } : {};
  return {
    providers: [
      provideLanguage(() => readLanguagePreference(readStorage('pi-kit.look', 'controller'))),
      { provide: COPILOT_INSPECTOR_AT_START, useValue: inspector },
      ...(connection ? [{ provide: BACKEND_CONNECTION, useValue: connection }] : []),
      ...(entry ? [{ provide: ENTRY_CONNECTION, useValue: entry }] : []),
      provideBrowserGlobalErrorListeners(),
      provideOpenUiSandbox(),
      provideCopilotKit({
        runtimeUrl: `${backend.url}${RUNTIME_PATH}`,
        headers: authorization,
        selfManagedAgents: {
          pi: new ThreadReplayAgent({
            runtimeUrl: `${backend.url}${RUNTIME_PATH}`,
            agentId: 'pi',
            headers: authorization,
            transport: 'rest',
            runtimeMode: 'sse',
          }),
          // A background agent's transcript: the same replay transport, the agent's id as thread id.
          'pi-bg': new ThreadReplayAgent({
            runtimeUrl: `${backend.url}${RUNTIME_PATH}`,
            agentId: 'pi-bg',
            headers: authorization,
            transport: 'rest',
            runtimeMode: 'sse',
          }),
        },
        // <cpk-web-inspector> covers part of the page and takes pointer events, so it is off unless Settings › Advanced turns it on (read at load).
        enableInspector: inspector,
        // pi's built-in render_a2ui tool and bundled pi-ui skill supply its generation contract.
        // Browser-provided schemas/context are not forwarded to pi.
        a2ui: { catalog: piKitA2uiCatalog, includeSchema: false, loadingComponent: PkA2uiLoading },
        openGenerativeUI: {},
      }),
      // CopilotKit 0.6.0 only mounts the inspector when `isDevMode()`, and an explicit `enableInspector: true` does not override that; the packaged app is a
      // production build, so the switch also answers CopilotKit's (internal) development-mode token. Pinned with the package.
      ...(inspector ? [{ provide: ɵCOPILOTKIT_INSPECTOR_DEVELOPMENT_MODE, useValue: true }] : []),
      // MCP Apps: host info, capabilities and the idle timeout of apps. The transcript draws them with
      // `PkMcpApp`, which ranks above the stock renderer this also registers.
      provideMCPApps({ hostInfo: { name: 'pi-kit', version: '0.0.0' } }),
      // "Show thinking expanded" (Settings › Appearance): the thinking trace reads the preference when it is drawn.
      {
        provide: PK_THINKING_OPEN,
        useFactory: () => {
          const prefs = inject(ViewPrefs);
          return () => prefs.thinkingExpanded();
        },
      },
      // Ports: where two domains read each other, one of them declares an abstract class and the composition root provides the other's store, because
      // a library cannot import what imports it. `ThreadShell` is the shell store (it lives in the app); `WorktreeReview` is review mode's store, which imports
      // the threads; `ChatTree` and `ChatConnectors` are the session tree and the connectors, which import the chat.
      { provide: ThreadShell, useExisting: ShellStore },
      { provide: WorktreeReview, useExisting: ChangesStore },
      { provide: ChatTree, useExisting: GraphStore },
      { provide: ChatConnectors, useExisting: ConnectorsStore },
      // The transcript and the composer components, for the Agents panel's view of a background agent.
      { provide: TRANSCRIPT_VIEW, useValue: Transcript },
      { provide: AGENT_INPUT_VIEW, useValue: AgentInputContainer },
      // The page of a thread that has no message belongs to the threads domain and is a lazy chunk; the chat page asks for it when a new thread opens.
      {
        provide: EMPTY_THREAD_PAGE,
        useValue: () => import('@pi-kit/threads/feature-new-thread').then((m) => m.NewThreadPage),
      },
      {
        provide: ROOM_LEAD_CONTROLS,
        useValue: () => Promise.resolve(ThreadModelPicker),
      },
      {
        provide: ROOM_PROSE,
        useValue: () => import('@pi-kit/chat/ui').then((m) => m.Prose),
      },
      {
        provide: ROOM_DIALOG,
        useValue: () => import('@pi-kit/chat/ui').then((m) => m.PiDialog),
      },
      {
        provide: MCP_FALLBACK_THREAD,
        useFactory: () => {
          const room = inject(OpenRoomStore);
          return () => room.localLeadThreadId();
        },
      },
      {
        provide: ROOM_MCP_APP,
        useValue: () => Promise.resolve(PkRoomMcpApp),
      },
      {
        provide: NEW_THREAD_COMPOSER,
        useValue: () =>
          import('@pi-kit/threads/feature-new-thread').then((m) => ({ row: m.WhereRow, hint: m.WhereHint })),
      },
      {
        provide: ARTIFACT_VIEWS,
        multi: true,
        useFactory: (): ArtifactView => {
          const devices = inject(MobileDevicesStore);
          const ui = inject(UiStore);
          effect(() => {
            if (ui.panel() === 'artifacts') untracked(() => void devices.load());
          });
          void devices.load();
          return {
            id: 'mobile-devices',
            label: 'mobileDevices.view.title',
            icon: 'settings-mobile-devices',
            visible: computed(() => devices.enabled()),
            load: () => import('@pi-kit/mobile-devices/feature-view').then((m) => m.MobileDevicesView),
          };
        },
      },
    ],
  };
}

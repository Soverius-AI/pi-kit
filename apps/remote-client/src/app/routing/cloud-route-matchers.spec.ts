import { UrlSegment, UrlSegmentGroup, type UrlMatcher } from '@angular/router';
import { CloudRoutes } from '@pi-kit/remote-ui';
import { CloudRouteMatchers } from './cloud-route-matchers';

describe('CloudRouteMatchers', () => {
  type Name = 'personal' | 'workspace' | 'settings' | 'setup';
  type Shape = [url: string, matcher: Name, params: Record<string, string>];

  const team = '11111111-1111-4111-8111-111111111111';
  const computer = '33333333-3333-4333-8333-333333333333';
  const session = 'thread-1';
  const teamUrl = `/teams/${team}`;
  const computerUrl = `${teamUrl}/computers/${computer}`;
  const matchers: Record<Name, UrlMatcher> = {
    personal: CloudRouteMatchers.personal,
    workspace: CloudRouteMatchers.workspace,
    settings: CloudRouteMatchers.settings,
    setup: CloudRouteMatchers.setup,
  };
  const names: Name[] = ['personal', 'workspace', 'settings', 'setup'];
  const match = (name: Name, url: string): { consumed: string; params: Record<string, string> } | null => {
    const segments = url
      .split('/')
      .slice(1)
      .map((path) => new UrlSegment(path, {}));
    const result = matchers[name](segments, new UrlSegmentGroup(segments, {}), {});
    return (
      result && {
        consumed: '/' + result.consumed.map(({ path }) => path).join('/'),
        params: Object.fromEntries(Object.entries(result.posParams ?? {}).map(([key, { path }]) => [key, path])),
      }
    );
  };
  const matching = (url: string): Name[] => names.filter((name) => match(name, url));
  const shapes: Shape[] = [
    ['/workspace', 'personal', {}],
    [`/workspace/sessions/${session}`, 'personal', { session }],
    [teamUrl, 'workspace', { team }],
    [computerUrl, 'workspace', { team, computer }],
    [`${computerUrl}/sessions/${session}`, 'workspace', { team, computer, session }],
    [`${teamUrl}/settings`, 'settings', { team }],
    ...CloudRoutes.settingsTabs.map((tab): Shape => [`${teamUrl}/settings/${tab}`, 'settings', { team, tab }]),
    [`${teamUrl}/add-computer`, 'setup', { team }],
    [`${computerUrl}/setup`, 'setup', { team, computer }],
    ...CloudRoutes.setupSteps.map((step): Shape => [`${computerUrl}/setup/${step}`, 'setup', { team, computer, step }]),
    ...CloudRoutes.extensions.map((only): Shape => [
      `${computerUrl}/extend/${only}`,
      'setup',
      { team, computer, only },
    ]),
  ];

  it.each(shapes)('matches %s as %s only, with its parameters', (url, name, params) => {
    expect(matching(url)).toEqual([name]);
    expect(match(name, url)).toEqual({ consumed: url, params });
  });

  it('knows the settings tabs, setup steps and extensions the pages have', () => {
    expect(CloudRoutes.settingsTabs).toEqual(['remotes', 'members', 'policy', 'runners', 'general', 'usage']);
    expect(CloudRoutes.setupSteps).toEqual(['connect', 'models', 'project', 'start']);
    expect(CloudRoutes.extensions).toEqual(['models', 'project', 'skills']);
  });

  it.each([
    ['a settings tab that does not exist', `${teamUrl}/settings/billing`],
    ['a settings tab in another case', `${teamUrl}/settings/Members`],
    ['more than a settings tab', `${teamUrl}/settings/members/alice`],
    ['a setup step that does not exist', `${computerUrl}/setup/where`],
    ['an extension as a setup step', `${computerUrl}/setup/skills`],
    ['more than a setup step', `${computerUrl}/setup/models/anthropic`],
    ['an extension that does not exist', `${computerUrl}/extend/connect`],
    ['an extension without a name', `${computerUrl}/extend`],
    ['more than an extension', `${computerUrl}/extend/skills/review`],
    ['a setup without a computer', `${teamUrl}/setup`],
    ['a setup step without a computer', `${teamUrl}/setup/models`],
    ['adding a computer to a computer', `${computerUrl}/add-computer`],
    ['more than adding a computer', `${teamUrl}/add-computer/desktop`],
    ['the teams without a team', '/teams'],
    ['a team without an id', '/teams/'],
    ['the computers without a computer', `${teamUrl}/computers`],
    ['a computer without an id', `${teamUrl}/computers/`],
    ['the sessions of a computer without a session', `${computerUrl}/sessions`],
    ['a session without an id', `${computerUrl}/sessions/`],
    ['more than a session', `${computerUrl}/sessions/${session}/files`],
    ['a session of a team without a computer', `${teamUrl}/sessions/${session}`],
    ['another page of a team', `${teamUrl}/members`],
    ['another page of a computer', `${computerUrl}/terminal`],
    ['the sessions of the personal workspace without a session', '/workspace/sessions'],
    ['another page of the personal workspace', '/workspace/settings'],
    ['more than a personal session', `/workspace/sessions/${session}/files`],
    ['a personal workspace under another name', '/Workspace'],
    ['the start page', '/'],
    ['the fleet', '/fleet'],
    ['the sessions', '/sessions'],
    ['the sign-in page', '/sign-in'],
    ['the desktop setup page', '/setup/desktop'],
    ['a workbench of the relay', `/workbench/${computer}`],
  ])('leaves %s to the other routes', (_, url) => {
    expect(matching(url)).toEqual([]);
  });
});

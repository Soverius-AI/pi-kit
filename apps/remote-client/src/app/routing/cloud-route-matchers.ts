import type { UrlMatchResult, UrlMatcher, UrlSegment } from '@angular/router';
import { CloudRoutes } from '@pi-kit/remote-ui';

type Pattern = readonly string[];

export class CloudRouteMatchers {
  private static readonly team = [CloudRoutes.teams, ':team'];
  private static readonly computer = [...CloudRouteMatchers.team, CloudRoutes.computers, ':computer'];

  static readonly personal: UrlMatcher = (segments) =>
    CloudRouteMatchers.match(segments, [
      [CloudRoutes.workspace],
      [CloudRoutes.workspace, CloudRoutes.sessions, ':session'],
    ]);

  static readonly workspace: UrlMatcher = (segments) =>
    CloudRouteMatchers.match(segments, [
      CloudRouteMatchers.team,
      CloudRouteMatchers.computer,
      [...CloudRouteMatchers.computer, CloudRoutes.sessions, ':session'],
    ]);

  static readonly settings: UrlMatcher = (segments) =>
    CloudRouteMatchers.match(
      segments,
      [
        [...CloudRouteMatchers.team, CloudRoutes.settings],
        [...CloudRouteMatchers.team, CloudRoutes.settings, ':tab'],
      ],
      { tab: CloudRoutes.settingsTabs },
    );

  static readonly setup: UrlMatcher = (segments) =>
    CloudRouteMatchers.match(
      segments,
      [
        [...CloudRouteMatchers.team, CloudRoutes.addComputer],
        [...CloudRouteMatchers.computer, CloudRoutes.setup],
        [...CloudRouteMatchers.computer, CloudRoutes.setup, ':step'],
        [...CloudRouteMatchers.computer, CloudRoutes.extend, ':only'],
      ],
      { step: CloudRoutes.setupSteps, only: CloudRoutes.extensions },
    );

  private static match(
    segments: UrlSegment[],
    patterns: readonly Pattern[],
    allowed: Readonly<Record<string, readonly string[]>> = {},
  ): UrlMatchResult | null {
    for (const pattern of patterns) {
      if (pattern.length !== segments.length) continue;
      const posParams: Record<string, UrlSegment> = {};
      const matched = pattern.every((part, index) => {
        const segment = segments[index];
        if (!part.startsWith(':')) return part === segment.path;
        const name = part.slice(1);
        if (!segment.path || (allowed[name] && !allowed[name].includes(segment.path))) return false;
        posParams[name] = segment;
        return true;
      });
      if (matched) return { consumed: segments, posParams };
    }
    return null;
  }
}

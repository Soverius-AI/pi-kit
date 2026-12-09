import type { Routes } from '@angular/router';
import { CloudRoutes } from '@pi-kit/remote-ui';
import { CloudGuards } from './routing/cloud-guards';
import { CloudRouteMatchers } from './routing/cloud-route-matchers';

export const appRoutes: Routes = [
  { path: '', pathMatch: 'full', canActivate: [CloudGuards.home], children: [] },
  {
    path: CloudRoutes.signIn,
    canActivate: [CloudGuards.signedOut],
    data: { page: 'entry' },
    loadComponent: () => import('./pages/sign-in-page').then((page) => page.SignInPage),
  },
  {
    path: CloudRoutes.desktopSetup,
    data: { page: 'entry' },
    loadComponent: () => import('./pages/desktop-setup-page').then((page) => page.DesktopSetupPage),
  },
  {
    path: CloudRoutes.accountDeletion,
    canActivate: [CloudGuards.restored],
    data: { page: 'entry' },
    loadComponent: () => import('./pages/account-deletion-page').then((page) => page.AccountDeletionPage),
  },
  {
    path: CloudRoutes.account,
    canActivate: [CloudGuards.account],
    data: { page: 'account' },
    loadComponent: () => import('./pages/account-page').then((page) => page.AccountPage),
  },
  {
    path: CloudRoutes.invitation,
    canActivate: [CloudGuards.invited],
    data: { page: 'entry', loading: 'cloud.teams.join.opening' },
    loadComponent: () => import('./pages/invitation-page').then((page) => page.InvitationPage),
  },
  {
    path: CloudRoutes.fleet,
    canActivate: [CloudGuards.member],
    data: { page: 'fleet', loading: 'cloud.workspace.fleet.loading', loadFailed: 'cloud.workspace.fleet.loadFailed' },
    loadComponent: () => import('@pi-kit/remote-workspace/feature-fleet').then((feature) => feature.FleetPage),
  },
  {
    path: CloudRoutes.sessions,
    canActivate: [CloudGuards.member],
    data: { page: 'activity', loading: 'cloud.workspace.activity.loading' },
    loadComponent: () =>
      import('@pi-kit/remote-workspace/feature-activity').then((feature) => feature.SessionActivityPage),
  },
  {
    matcher: CloudRouteMatchers.personal,
    canActivate: [CloudGuards.signedIn],
    data: { page: 'workspace' },
    loadComponent: () => import('./pages/personal-workspace-page').then((page) => page.PersonalWorkspacePage),
  },
  {
    matcher: CloudRouteMatchers.settings,
    canActivate: [CloudGuards.team],
    data: { page: 'settings', loading: 'cloud.teams.settings.loading', loadFailed: 'cloud.teams.settings.loadFailed' },
    loadComponent: () => import('./pages/team-settings-page').then((page) => page.TeamSettingsPage),
  },
  {
    matcher: CloudRouteMatchers.setup,
    canActivate: [CloudGuards.team, CloudGuards.owner],
    data: { page: 'workspace' },
    loadComponent: () =>
      import('@pi-kit/remote-workspace/feature-add-computer').then((feature) => feature.AddComputerPage),
  },
  {
    matcher: CloudRouteMatchers.workspace,
    canActivate: [CloudGuards.team],
    data: { page: 'workspace' },
    loadComponent: () => import('./pages/workspace-page').then((page) => page.WorkspacePage),
  },
  { path: '**', redirectTo: '' },
];

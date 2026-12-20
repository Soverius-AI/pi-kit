import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { join } from 'node:path';
import { Git } from '../support/git.mjs';
import { GitHttpBackend } from '../support/git-http-backend.mjs';

export const workspaceRepository = 'release/private-demo';
export const workspaceGitToken = 'github_pat_pikit_workspace_fixture_only_2026';
export const workspaceGitOrigin = 'https://workspace-git:8443';
export const fixtureSkill = { name: 'team-release', source: 'https://github.com/release/team-skills.git' };
export const workspaceReadme = 'Private workspace checkout fixture.';

export class WorkspaceGit {
  static start({ root, tls, project }) {
    const working = join(tls, 'git-seed');
    const repositories = join(tls, 'workspace-repositories');
    mkdirSync(join(repositories, 'release'), { recursive: true });
    Git.run(tls, 'init', '-q', working);
    writeFileSync(join(working, 'README.md'), workspaceReadme + '\n');
    Git.run(working, 'add', '.');
    Git.run(working, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'Fixture');
    Git.run(tls, 'clone', '-q', '--bare', working, join(repositories, workspaceRepository + '.git'));

    const skill = join(working, 'skills', fixtureSkill.name);
    mkdirSync(skill, { recursive: true });
    const versions = ['Initial team release procedure.', 'Updated team release procedure.'].map((instruction) => {
      writeFileSync(
        join(skill, 'SKILL.md'),
        `---\nname: ${fixtureSkill.name}\ndescription: Check the release.\n---\n${instruction}\n`,
      );
      Git.run(working, 'add', '.');
      Git.run(
        working,
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=fixture@example.invalid',
        'commit',
        '-qm',
        instruction,
      );
      return { instruction, commit: Git.run(working, 'rev-parse', 'HEAD') };
    });
    Git.run(tls, 'clone', '-q', '--bare', working, join(repositories, 'release/team-skills.git'));

    const name = `${project}-workspace-git`;
    execFileSync(
      'docker',
      [
        'run',
        '-d',
        '--name',
        name,
        // Linux bind mounts retain the host UID. Serve as the owner so Git can verify both repositories.
        ...(process.platform === 'linux' && process.getuid() !== 0
          ? ['--user', `${process.getuid()}:${process.getgid()}`]
          : []),
        '--network',
        `${project}_identity`,
        '--network-alias',
        'workspace-git',
        '--network-alias',
        'github.com',
        '-v',
        `${join(root, 'infra')}:/pikit/infra:ro`,
        '-v',
        `${repositories}:/repositories:ro`,
        '-v',
        `${join(tls, 'cert.pem')}:/tls/cert.pem:ro`,
        '-v',
        `${join(tls, 'key.pem')}:/tls/key.pem:ro`,
        '--entrypoint',
        'node',
        'pikit-workspace:local',
        '/pikit/infra/workspace/git-fixture.mjs',
        '--serve',
      ],
      { timeout: 45_000 },
    );
    return { versions, stop: () => execFileSync('docker', ['rm', '-f', name], { timeout: 30_000 }) };
  }
}

if (process.argv.includes('--serve')) {
  const auth = Git.basicAuth(workspaceGitToken);
  const serve = (port, repo, credential) =>
    createServer(
      {
        cert: readFileSync('/tls/cert.pem'),
        key: readFileSync('/tls/key.pem'),
      },
      (request, response) => {
        const url = new URL(request.url, workspaceGitOrigin);
        if (url.pathname !== repo + '/info/refs' && url.pathname !== repo + '/git-upload-pack') {
          response.writeHead(404).end();
          return;
        }
        if (request.headers.authorization !== credential) {
          response.writeHead(401, { 'WWW-Authenticate': 'Basic realm="workspace fixture"' }).end();
          return;
        }
        GitHttpBackend.serve(request, response, { root: '/repositories', url }).catch(() => response.destroy());
      },
    ).listen(port, '0.0.0.0');
  serve(8443, `/${workspaceRepository}.git`, auth);
  serve(443, '/release/team-skills.git');
}

import { spawn } from 'node:child_process';

export class GitHttpBackend {
  static async serve(request, response, { root, url, user }) {
    const child = spawn('git', ['http-backend'], {
      stdio: ['pipe', 'pipe', 'inherit'],
      env: {
        PATH: process.env.PATH,
        GIT_PROJECT_ROOT: root,
        GIT_HTTP_EXPORT_ALL: '1',
        PATH_INFO: url.pathname,
        QUERY_STRING: url.search.slice(1),
        REQUEST_METHOD: request.method,
        CONTENT_TYPE: request.headers['content-type'] ?? '',
        CONTENT_LENGTH: request.headers['content-length'] ?? '',
        HTTP_GIT_PROTOCOL: request.headers['git-protocol'] ?? '',
        ...(user ? { REMOTE_USER: user } : {}),
      },
    });
    child.stdin.on('error', () => undefined);
    request.pipe(child.stdin);
    let header = Buffer.alloc(0);
    for await (const chunk of child.stdout) {
      if (response.headersSent) {
        response.write(chunk);
        continue;
      }
      header = Buffer.concat([header, chunk]);
      const split = header.indexOf('\r\n\r\n');
      if (split < 0) continue;
      const headers = Object.fromEntries(
        header
          .subarray(0, split)
          .toString()
          .split('\r\n')
          .map((line) => {
            const divider = line.indexOf(':');
            return [line.slice(0, divider).toLowerCase(), line.slice(divider + 1).trim()];
          }),
      );
      const status = Number(headers.status?.split(' ')[0] ?? 200);
      delete headers.status;
      response.writeHead(status, headers);
      response.write(header.subarray(split + 4));
    }
    if (!response.headersSent) response.writeHead(502);
    response.end();
  }
}

import { request } from 'node:https';

export class SecureRequest {
  static send(url, { ca, method = 'GET', body, token, cookie, origin, stream = false } = {}) {
    const json = body === undefined ? undefined : JSON.stringify(body);
    return new Promise((resolve, reject) => {
      const req = request(
        url,
        {
          method,
          ca,
          headers: {
            ...(json ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(json) } : {}),
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
            ...(cookie ? { Cookie: `__Host-pi-kit-remote=${cookie}` } : {}),
            ...(origin ? { Origin: origin } : {}),
          },
          signal: AbortSignal.timeout(stream ? 15_000 : 5000),
        },
        (res) => {
          if (stream) {
            resolve(res);
            return;
          }
          const chunks = [];
          res.on('data', (chunk) => chunks.push(chunk));
          res.once('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString() }));
          res.once('error', reject);
        },
      );
      req.once('error', reject);
      req.end(json);
    });
  }
}

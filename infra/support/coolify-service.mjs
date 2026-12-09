export class CoolifyService {
  constructor({ url, token, uuid }) {
    this.api = `${url.replace(/\/+$/, '')}/api/v1/services/${encodeURIComponent(uuid)}`;
    this.token = token;
  }

  async variable(key) {
    const variables = await this.call('GET', '/envs').catch((error) => {
      if (error.status === 403) return undefined;
      throw error;
    });
    const found = variables?.find((variable) => variable.key === key);
    return found?.real_value ?? found?.value ?? undefined;
  }

  async setVariable(key, value) {
    await this.call('PATCH', '/envs', { key, value }).catch((error) => {
      if (error.status !== 404) throw error;
      return this.call('POST', '/envs', { key, value });
    });
  }

  async setCompose(compose) {
    await this.call('PATCH', '', { docker_compose_raw: Buffer.from(compose).toString('base64') });
  }

  async restart() {
    const { message } = await this.call('POST', '/restart?latest=true');
    return message;
  }

  async call(method, path, body) {
    const response = await fetch(this.api + path, {
      method,
      headers: {
        Authorization: `Bearer ${this.token}`,
        Accept: 'application/json',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(30_000),
    });
    const text = await response.text();
    if (!response.ok) {
      const refusal = new Error(
        `Coolify answered ${method} ${path.split('?')[0]} with HTTP ${response.status}: ${text.slice(0, 300)}`,
      );
      refusal.status = response.status;
      throw refusal;
    }
    return text ? JSON.parse(text) : {};
  }
}

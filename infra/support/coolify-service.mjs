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
    if (!variables) return undefined;
    const found = variables.find((variable) => variable.key === key);
    if (!found) throw new Error(`The Coolify service has no ${key} variable. Add it to the service in Coolify once.`);
    return found.real_value ?? found.value ?? undefined;
  }

  async setVariable(key, value) {
    await this.call('PATCH', '/envs', { key, value });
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

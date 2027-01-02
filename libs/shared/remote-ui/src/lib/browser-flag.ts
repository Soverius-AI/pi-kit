export class BrowserFlag {
  constructor(private readonly key: string) {}

  read(): boolean {
    try {
      return localStorage.getItem(this.key) === 'on';
    } catch {
      return false;
    }
  }

  write(on: boolean): void {
    try {
      if (on) localStorage.setItem(this.key, 'on');
      else localStorage.removeItem(this.key);
    } catch {
      return;
    }
  }
}

/** A per-tab preference limited to known filter values. Never store free-form queries. */
export class SessionChoice {
  constructor(
    private readonly key: string,
    private readonly choices: readonly string[],
    private readonly fallback: string,
  ) {}

  read(): string {
    try {
      const value = sessionStorage.getItem(this.key);
      if (value && this.choices.includes(value)) return value;
    } catch {
      // Storage can be disabled in an embedded browser.
    }
    return this.fallback;
  }

  write(value: string | undefined): void {
    try {
      if (value && value !== this.fallback && this.choices.includes(value)) sessionStorage.setItem(this.key, value);
      else sessionStorage.removeItem(this.key);
    } catch {
      // The in-memory filter still works without storage.
    }
  }
}

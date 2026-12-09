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

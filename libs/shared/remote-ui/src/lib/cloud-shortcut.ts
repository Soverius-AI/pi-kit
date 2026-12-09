export class CloudShortcut {
  static readonly sidebar = new CloudShortcut('b');
  static readonly focus = new CloudShortcut('.');

  private constructor(private readonly key: string) {}

  matches(event: KeyboardEvent): boolean {
    return (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === this.key;
  }

  label(): string {
    const mac = /Mac|iPhone|iPad/.test(navigator.platform);
    return (mac ? '⌘' : 'Ctrl+') + this.key.toUpperCase();
  }
}

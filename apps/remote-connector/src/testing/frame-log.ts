export class FrameLog<T> {
  readonly all: T[] = [];
  private watchers: (() => boolean)[] = [];
  readonly push = (frame: T): void => {
    this.all.push(frame);
    this.watchers = this.watchers.filter((check) => !check());
  };

  seen(match: (frame: T) => boolean): Promise<T> {
    return new Promise((resolve) => {
      const check = () => {
        const frame = this.all.find(match);
        if (frame === undefined) return false;
        resolve(frame);
        return true;
      };
      if (!check()) this.watchers.push(check);
    });
  }
}

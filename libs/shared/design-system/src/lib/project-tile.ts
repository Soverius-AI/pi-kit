import { PkAvatar, type PkAvatarHue } from './avatar';

export class PkProjectTile {
  static hueOf(name: string): PkAvatarHue {
    return PkAvatar.hueOf(name);
  }

  static letterOf(name: string): string {
    const [first, second] = (name.match(/[\p{L}\p{N}]+/gu) ?? []).map((word) => [...word]);
    if (!first) return '•';
    if (second) return `${first[0] ?? ''}${second[0] ?? ''}`.toUpperCase();
    return (first[0] ?? '').toUpperCase() + (first[1] ?? '').toLowerCase();
  }
}

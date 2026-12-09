export type MarkdownImages = 'any' | 'local';

export class MarkdownImagePolicy {
  static readonly forbiddenTags: string[] = ['picture', 'source', 'video', 'audio', 'track', 'image', 'use', 'feImage'];
  static readonly forbiddenAttributes: string[] = ['srcset', 'sizes', 'ping', 'poster', 'background'];
  private static readonly removed = new Set(['source', 'video', 'audio', 'track', 'image', 'use', 'feimage']);
  private static readonly dropped = new Set(MarkdownImagePolicy.forbiddenAttributes);
  private static readonly navigating = new Set(['a', 'area']);
  private static readonly reference = /url\s*\(\s*(?!['"]?#)|image-set\s*\(/i;
  private static readonly escaped = /\\|@import/i;

  static apply(fragment: DocumentFragment): void {
    for (const element of Array.from(fragment.querySelectorAll('*'))) {
      if (!fragment.contains(element)) continue;
      const name = element.localName.toLowerCase();
      if (MarkdownImagePolicy.removed.has(name)) element.remove();
      else if (name === 'picture') element.replaceWith(...Array.from(element.childNodes));
      else if (name === 'img') MarkdownImagePolicy.image(element);
      else MarkdownImagePolicy.attributes(element, name);
    }
  }

  static local(address: string): boolean {
    const url = MarkdownImagePolicy.url(address);
    return !!url && (url.protocol === 'data:' || url.protocol === 'blob:' || url.origin === window.location.origin);
  }

  private static image(image: Element): void {
    const source = image.getAttribute('src') ?? '';
    for (const attribute of Array.from(image.attributes)) {
      if (!['src', 'alt', 'title'].includes(attribute.name.toLowerCase())) image.removeAttribute(attribute.name);
    }
    if (MarkdownImagePolicy.local(source)) return;
    image.removeAttribute('src');
    const label = image.getAttribute('alt')?.trim() || source;
    const url = MarkdownImagePolicy.url(source);
    if (!url || !/^https?:$/.test(url.protocol) || image.closest('a')) {
      image.replaceWith(image.ownerDocument.createTextNode(label));
      return;
    }
    const link = image.ownerDocument.createElement('a');
    link.setAttribute('href', url.href);
    link.setAttribute('target', '_blank');
    link.setAttribute('rel', 'noopener noreferrer');
    link.textContent = label;
    image.replaceWith(link);
  }

  private static attributes(element: Element, name: string): void {
    for (const attribute of Array.from(element.attributes)) {
      const key = attribute.name.toLowerCase();
      const link = key === 'href' || key === 'xlink:href';
      if (
        MarkdownImagePolicy.dropped.has(key) ||
        (key === 'src' && !MarkdownImagePolicy.local(attribute.value)) ||
        (link && !MarkdownImagePolicy.navigating.has(name) && !attribute.value.trim().startsWith('#')) ||
        (!link && MarkdownImagePolicy.reference.test(attribute.value)) ||
        (key === 'style' && MarkdownImagePolicy.escaped.test(attribute.value))
      )
        element.removeAttribute(attribute.name);
    }
  }

  private static url(address: string): URL | undefined {
    try {
      return new URL(address, window.document.baseURI);
    } catch {
      return undefined;
    }
  }
}

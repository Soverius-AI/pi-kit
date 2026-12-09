import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ThemeStore } from '@pi-kit/data-access';
import { MarkdownImagePolicy } from './image-policy';
import { markdownFragment } from './markdown-dom';
import { MermaidRenderer } from './mermaid-renderer';
import { Prose } from './prose';

describe('MarkdownImagePolicy', () => {
  const pixel = 'data:image/png;base64,iVBORw0KGgo=';
  const hostile = 'https://evil.example';

  const local = (html: string): HTMLElement => {
    const root = document.createElement('div');
    const fragment = markdownFragment(html, 'local');
    if (fragment) root.append(fragment);
    return root;
  };
  const reaches = (root: HTMLElement): string[] =>
    Array.from(root.querySelectorAll('*')).flatMap((element) =>
      Array.from(element.attributes)
        .filter(({ name, value }) => value.includes('evil.example') && !(element.localName === 'a' && name === 'href'))
        .map(({ name }) => `${element.localName}[${name}]`),
    );

  describe('in rendered markdown', () => {
    const render = async (text: string, images?: 'any' | 'local'): Promise<HTMLElement> => {
      TestBed.configureTestingModule({
        providers: [
          { provide: MermaidRenderer, useValue: { render: vi.fn() } },
          { provide: ThemeStore, useValue: { isDark: signal(false) } },
        ],
      });
      const fixture = TestBed.createComponent(Prose);
      fixture.componentRef.setInput('text', text);
      if (images) fixture.componentRef.setInput('images', images);
      await fixture.whenStable();
      return fixture.nativeElement as HTMLElement;
    };

    it('keeps every image while no policy is asked for', async () => {
      const root = await render(`![chart](${hostile}/chart.png)`);
      expect(root.querySelector('img')?.getAttribute('src')).toBe(`${hostile}/chart.png`);
    });

    it('shows an image of another origin as a link with its alternative text', async () => {
      const root = await render(`Before ![the chart](${hostile}/chart.png?d=secret "Title") after`, 'local');
      expect(root.querySelector('img')).toBeNull();
      const link = root.querySelector('a');
      expect(link?.getAttribute('href')).toBe(`${hostile}/chart.png?d=secret`);
      expect(link?.getAttribute('target')).toBe('_blank');
      expect(link?.getAttribute('rel')).toBe('noopener noreferrer');
      expect(link?.textContent).toBe('the chart');
      expect(root.textContent).toContain('Before the chart after');
    });

    it('labels a blocked image without alternative text with its address', async () => {
      const root = await render(`![](${hostile}/pixel.gif)`, 'local');
      expect(root.querySelector('a')?.textContent).toBe(`${hostile}/pixel.gif`);
    });

    it('keeps embedded images and images of this origin', async () => {
      const root = await render(`![inline](${pixel}) ![own](/brand/mark-gold.svg)`, 'local');
      const sources = Array.from(root.querySelectorAll('img')).map((image) => image.getAttribute('src'));
      expect(sources).toEqual([pixel, '/brand/mark-gold.svg']);
    });

    it('blocks addresses that only look local', async () => {
      const root = await render(`![a](//evil.example/a.png) ![c](https:evil.example/c.png)`, 'local');
      expect(root.querySelector('img')).toBeNull();
      expect(reaches(root)).toEqual([]);
    });

    it('does not nest a link inside the link that wraps a blocked image', async () => {
      const root = await render(`[![badge](${hostile}/badge.svg)](https://example.com/project)`, 'local');
      expect(root.querySelector('img')).toBeNull();
      expect(root.querySelectorAll('a')).toHaveLength(1);
      expect(root.querySelector('a')?.getAttribute('href')).toBe('https://example.com/project');
      expect(root.querySelector('a')?.textContent).toBe('badge');
    });
  });

  describe('in markup that reaches the sanitizer', () => {
    it('drops candidate sources of a kept image', () => {
      const root = local(`<img src="${pixel}" srcset="${hostile}/2x.png 2x" sizes="100vw" alt="pixel">`);
      const image = root.querySelector('img');
      expect(image?.getAttribute('src')).toBe(pixel);
      expect(image?.getAttribute('alt')).toBe('pixel');
      expect(image?.hasAttribute('srcset')).toBe(false);
      expect(image?.hasAttribute('sizes')).toBe(false);
    });

    it('drops picture sources and replaces the image they wrap', () => {
      const root = local(
        `<picture><source srcset="${hostile}/a.webp" type="image/webp"><img src="${hostile}/a.png" alt="A"></picture>`,
      );
      expect(root.querySelector('picture, source, img')).toBeNull();
      expect(root.querySelector('a')?.textContent).toBe('A');
      expect(reaches(root)).toEqual([]);
    });

    it('drops media elements and their posters', () => {
      const root = local(
        `<video poster="${hostile}/p.png" src="${hostile}/v.mp4"><track src="${hostile}/t.vtt"></video>` +
          `<audio src="${hostile}/a.mp3"></audio><p>text</p>`,
      );
      expect(root.querySelector('video, audio, track')).toBeNull();
      expect(root.textContent).toContain('text');
      expect(reaches(root)).toEqual([]);
    });

    it('drops SVG images, references to other documents and paint servers of another address', () => {
      const root = local(
        `<svg><image href="${hostile}/i.png" /><use href="${hostile}/s.svg#x" /><use xlink:href="${hostile}/s.svg#y" />` +
          `<rect fill="url(${hostile}/p.svg#a)" /><circle fill="url(#gradient)" /></svg>`,
      );
      expect(root.querySelector('image, use')).toBeNull();
      expect(root.querySelector('rect')?.hasAttribute('fill')).toBe(false);
      expect(root.querySelector('circle')?.getAttribute('fill')).toBe('url(#gradient)');
      expect(reaches(root)).toEqual([]);
    });

    it('drops styles that load an address and keeps the ones that only lay out', () => {
      const root = local(
        `<span id="a" style="background:url(${hostile}/b.png)">a</span>` +
          `<span id="b" style="background:u\\72l(${hostile}/b.png)">b</span>` +
          `<span id="c" style="background-image: image-set('${hostile}/b.png' 1x)">c</span>` +
          `<span id="d" style="height:1.2em;vertical-align:-0.25em">d</span>`,
      );
      expect(root.querySelector('#a')?.hasAttribute('style')).toBe(false);
      expect(root.querySelector('#b')?.hasAttribute('style')).toBe(false);
      expect(root.querySelector('#c')?.hasAttribute('style')).toBe(false);
      expect(root.querySelector('#d')?.getAttribute('style')).toContain('vertical-align');
      expect(reaches(root)).toEqual([]);
    });

    it('drops link pings and legacy backgrounds, and keeps where the link goes', () => {
      const root = local(
        `<a href="https://example.com/docs" ping="${hostile}/ping">docs</a>` +
          `<table background="${hostile}/bg.png"><tbody><tr><td background="${hostile}/cell.png">cell</td></tr></tbody></table>`,
      );
      expect(root.querySelector('a')?.getAttribute('href')).toBe('https://example.com/docs');
      expect(root.querySelector('a')?.hasAttribute('ping')).toBe(false);
      expect(reaches(root)).toEqual([]);
    });

    it('leaves the same markup untouched without the policy', () => {
      const fragment = markdownFragment(`<img src="${hostile}/a.png" srcset="${hostile}/2x.png 2x" alt="A">`);
      expect(fragment?.querySelector('img')?.getAttribute('src')).toBe(`${hostile}/a.png`);
      expect(fragment?.querySelector('img')?.hasAttribute('srcset')).toBe(true);
    });
  });

  it('tells local addresses from the rest', () => {
    for (const address of [
      pixel,
      'blob:https://cloud.example/1',
      '/brand/mark.svg',
      'brand/mark.svg',
      `${location.origin}/a.png`,
    ])
      expect(MarkdownImagePolicy.local(address)).toBe(true);
    for (const address of [
      `${hostile}/a.png`,
      '//evil.example/a.png',
      '/\\evil.example/a.png',
      'http://[',
      'ftp://evil.example/a.png',
    ])
      expect(MarkdownImagePolicy.local(address)).toBe(false);
  });
});

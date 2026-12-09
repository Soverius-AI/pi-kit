import { PkProjectTile } from './project-tile';

describe('PkProjectTile', () => {
  it('gives a project the same colour every time, from the theme’s own hues, whatever the case or the spaces', () => {
    expect(PkProjectTile.hueOf('pi-kit')).toBe(PkProjectTile.hueOf('pi-kit'));
    expect(PkProjectTile.hueOf('  Pi-Kit ')).toBe(PkProjectTile.hueOf('pi-kit'));
    for (const name of ['pi-kit', 'reporting-api', 'notes', 'docs', 'Älgen', 'x', ''])
      expect(['primary', 'info', 'success', 'secondary', 'neutral']).toContain(PkProjectTile.hueOf(name));
  });

  it('spreads names over the hues (not all the same colour)', () => {
    const names = ['pi-kit', 'reporting-api', 'notes', 'website', 'infra', 'mobile', 'docs', 'billing', 'search', 'ml'];
    expect(new Set(names.map(PkProjectTile.hueOf)).size).toBeGreaterThanOrEqual(3);
  });

  it('is pinned for a few names, so a change of the hash is a deliberate one', () => {
    expect(['pi-kit', 'reporting-api', 'notes', 'website', 'mobile'].map(PkProjectTile.hueOf)).toEqual([
      'success',
      'primary',
      'secondary',
      'neutral',
      'info',
    ]);
  });

  it('the letters are the initials of the first two words, or the first two characters of one word', () => {
    expect(PkProjectTile.letterOf('pi-kit')).toBe('PK');
    expect(PkProjectTile.letterOf('pi-ki-soverius')).toBe('PK');
    expect(PkProjectTile.letterOf('  -reporting')).toBe('Re');
    expect(PkProjectTile.letterOf('3d-models')).toBe('3M');
    expect(PkProjectTile.letterOf('émile')).toBe('Ém');
    expect(PkProjectTile.letterOf('a')).toBe('A');
    expect(PkProjectTile.letterOf('---')).toBe('•');
  });
});

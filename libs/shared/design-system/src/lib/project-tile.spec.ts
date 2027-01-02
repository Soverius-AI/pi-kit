import { PkProjectTile } from './project-tile';

describe('PkProjectTile', () => {
  it('keeps stable theme colours across projects, ignoring case and whitespace', () => {
    expect(
      ['pi-kit', '  Pi-Kit ', 'reporting-api', 'notes', 'website', 'mobile', 'Älgen', ''].map(PkProjectTile.hueOf),
    ).toEqual(['success', 'success', 'primary', 'secondary', 'neutral', 'info', 'primary', 'secondary']);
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

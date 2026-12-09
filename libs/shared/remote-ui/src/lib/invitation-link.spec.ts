import { CloudInvitationLink } from './invitation-link';

describe('CloudInvitationLink', () => {
  const token = 'A'.repeat(43);
  const origin = 'https://cloud.example.com';
  const link = `${origin}/#invite=${token}`;

  beforeEach(() => sessionStorage.clear());

  it('reads an invitation link and writes the same link back', () => {
    expect(CloudInvitationLink.parse(`  ${link}  `)).toEqual({ origin, token });
    expect(CloudInvitationLink.format({ origin, token })).toBe(link);
  });

  it.each([
    ['a token in the query', `${origin}/?invite=${token}`],
    ['a path', `${origin}/join#invite=${token}`],
    ['a query beside the fragment', `${origin}/?next=/fleet#invite=${token}`],
    ['credentials in the address', `https://user:secret@cloud.example.com/#invite=${token}`],
    ['two tokens', `${link}&invite=${token}`],
    ['a short token', `${origin}/#invite=abc`],
    ['no token', `${origin}/#`],
    ['another scheme', `javascript:alert(1)#invite=${token}`],
    ['text that is not an address', 'join us'],
    ['an address longer than a link', `${origin}/#invite=${token}&pad=${'x'.repeat(2048)}`],
  ])('refuses %s', (_name, value) => {
    expect(CloudInvitationLink.parse(value)).toBeUndefined();
  });

  it('takes the token of a fragment and keeps it for this tab only', () => {
    expect(CloudInvitationLink.take(`invite=${token}`)).toBe(token);
    expect(sessionStorage.getItem('pi-kit.cloud.invitation')).toBe(token);
    expect(localStorage.getItem('pi-kit.cloud.invitation')).toBeNull();
    expect(CloudInvitationLink.take(null)).toBe(token);
    expect(CloudInvitationLink.take('other=1')).toBe(token);
  });

  it('forgets the kept token when a fragment carries a token that is not one', () => {
    CloudInvitationLink.remember(token);
    expect(CloudInvitationLink.take('invite=short')).toBeNull();
    expect(CloudInvitationLink.take(null)).toBeNull();
  });

  it('ignores a kept value that is not a token, and forgets on request', () => {
    sessionStorage.setItem('pi-kit.cloud.invitation', 'tampered');
    expect(CloudInvitationLink.take(null)).toBeNull();
    CloudInvitationLink.remember(token);
    CloudInvitationLink.clear();
    expect(CloudInvitationLink.take(null)).toBeNull();
  });

  it('works without tab storage', () => {
    const refuse = (): never => {
      throw new Error('denied');
    };
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(refuse);
    const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(refuse);
    const remove = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(refuse);
    try {
      expect(CloudInvitationLink.take(`invite=${token}`)).toBe(token);
      expect(CloudInvitationLink.take(null)).toBeNull();
      expect(() => CloudInvitationLink.clear()).not.toThrow();
    } finally {
      set.mockRestore();
      get.mockRestore();
      remove.mockRestore();
    }
  });
});

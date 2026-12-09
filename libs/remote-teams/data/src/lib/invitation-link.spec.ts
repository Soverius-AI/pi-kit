import { CloudInvitationLink } from '@pi-kit/remote-ui';

describe('CloudInvitationLink', () => {
  const origin = 'https://cloud.example.com';
  const token = 'i'.repeat(43);
  const key = 'pi-kit.cloud.invitation';

  beforeEach(() => sessionStorage.clear());
  afterEach(() => sessionStorage.clear());

  describe('parse', () => {
    it('reads the Cloud and the invitation of a link, and writes the same link again', () => {
      const link = CloudInvitationLink.format({ origin, token });

      expect(link).toBe(`${origin}/#invite=${token}`);
      expect(CloudInvitationLink.parse(link)).toEqual({ origin, token });
      expect(CloudInvitationLink.parse(`  ${link}\n`)).toEqual({ origin, token });
    });

    it.each([
      ['no address at all', 'join my team'],
      ['an address without encryption', `http://cloud.example.com/#invite=${token}`],
      ['an address with credentials', `https://user:secret@cloud.example.com/#invite=${token}`],
      ['an address with a path', `${origin}/teams/#invite=${token}`],
      ['an address with a query', `${origin}/?invite=${token}#invite=${token}`],
      ['an invitation in the query only', `${origin}/?invite=${token}`],
      ['no invitation', `${origin}/#team=acme`],
      ['two invitations', `${origin}/#invite=${token}&invite=${token}`],
      ['an invitation that is too short', `${origin}/#invite=${token.slice(1)}`],
      ['an invitation with other characters', `${origin}/#invite=${'!'.repeat(43)}`],
      ['a link that is too long', `${origin}/#invite=${token}&pad=${'p'.repeat(2048)}`],
    ])('takes %s for no invitation', (_, value) => {
      expect(CloudInvitationLink.parse(value)).toBeUndefined();
    });
  });

  describe('take', () => {
    it('takes the invitation of the fragment and remembers it for this tab', () => {
      expect(CloudInvitationLink.take(`from=mail&invite=${token}`)).toBe(token);

      expect(sessionStorage.getItem(key)).toBe(token);
      expect(CloudInvitationLink.take(null)).toBe(token);
      expect(CloudInvitationLink.take('team=acme')).toBe(token);
    });

    it('forgets what it remembered when the fragment carries something that is no invitation', () => {
      CloudInvitationLink.remember(token);

      expect(CloudInvitationLink.take('invite=nonsense')).toBeNull();

      expect(sessionStorage.getItem(key)).toBeNull();
      expect(CloudInvitationLink.take(null)).toBeNull();
    });

    it('trusts nothing in the storage of the tab that is no invitation', () => {
      sessionStorage.setItem(key, 'nonsense');

      expect(CloudInvitationLink.take(null)).toBeNull();
    });

    it('has no invitation once it was cleared, or when the tab offers no storage', () => {
      CloudInvitationLink.remember(token);
      CloudInvitationLink.clear();
      expect(CloudInvitationLink.take(null)).toBeNull();

      const blocked = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
        throw new DOMException('Blocked.', 'SecurityError');
      });
      expect(CloudInvitationLink.take(null)).toBeNull();
      blocked.mockRestore();
    });
  });
});

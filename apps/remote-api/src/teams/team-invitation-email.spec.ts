import { describe, expect, it } from 'vitest';
import { TeamInvitationEmail } from './team-invitation-email';

describe('Team invitation email', () => {
  const url = 'https://cloud.example.test/#invite=5Zb3mQx8T1rYc0Lw9KpVdUeHsJgAfNoRiBtCyEzXuM4';
  const render = (data: Parameters<TeamInvitationEmail['render']>[0]) => {
    const mail = new TeamInvitationEmail().render(data);
    return { ...mail, html: String(mail.html) };
  };

  it.each(['viewer', 'operator'] as const)('keeps the English %s invitation as it was', (role) => {
    expect(render({ team: 'Engineering & <Ops>', role, url })).toMatchSnapshot();
  });

  it('keeps Hebrew invitations right to left with the team name escaped', () => {
    const mail = render({ team: 'Team <A>', role: 'viewer', url, locale: 'he' });
    expect(mail.html).toContain('dir="rtl"');
    expect(mail.html).toContain('Team &lt;A&gt;');
    expect(mail.subject).toContain('Team <A>');
  });
  it('writes English for an English reader and for a reader without a language', () => {
    const unknown = render({ team: 'Engineering', role: 'viewer', url });
    expect(render({ team: 'Engineering', role: 'viewer', url, locale: 'en' })).toEqual(unknown);
    expect(unknown.subject).toBe('Join Engineering on pi-kit Cloud');
    expect(unknown.text).toContain('join Engineering as a viewer');
    expect(unknown.text).toContain(`Review invitation: ${url}`);
  });

  it.each([
    ['viewer', 'Viewer'],
    ['operator', 'Operator'],
  ] as const)('writes German for a German reader invited as %s', (role, name) => {
    const mail = render({ team: 'Engineering', role, url, locale: 'de' });
    expect(mail.subject).toBe('Engineering bei pi-kit Cloud beitreten');
    expect(mail.text).toContain(`Du wurdest eingeladen, Engineering als ${name} beizutreten.`);
    expect(mail.text).toContain(`Einladung prüfen: ${url}`);
    expect(mail.text).toContain('Dieser Link läuft in sieben Tagen ab.');
    expect(mail.html).toContain(`<a href="${url}">Einladung prüfen</a>`);
    expect(mail.html).toContain('<h1>Engineering bei pi-kit Cloud beitreten</h1>');
    expect(mail.text + mail.html).not.toMatch(/invited|Review invitation|expires/);
  });

  it('escapes the team name in German HTML', () => {
    const mail = render({ team: 'R&D <Labs>', role: 'viewer', url, locale: 'de' });
    expect(mail.subject).toBe('R&D <Labs> bei pi-kit Cloud beitreten');
    expect(mail.html).toContain('<h1>R&amp;D &lt;Labs&gt; bei pi-kit Cloud beitreten</h1>');
  });
});

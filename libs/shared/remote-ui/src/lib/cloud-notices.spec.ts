import { TestBed } from '@angular/core/testing';
import { CloudNotices } from './cloud-notices';

describe('CloudNotices', () => {
  it('holds the one notice of the shell until it is cleared or replaced', () => {
    const notices = TestBed.inject(CloudNotices);
    expect(notices.message()).toBeNull();
    notices.show({ key: 'cloud.workspace.shell.accessChanged' });
    notices.show({ key: 'cloud.teams.computers.removed', params: { name: 'Mac Studio' } });
    expect(notices.message()).toEqual({ key: 'cloud.teams.computers.removed', params: { name: 'Mac Studio' } });
    notices.clear();
    expect(notices.message()).toBeNull();
  });
});

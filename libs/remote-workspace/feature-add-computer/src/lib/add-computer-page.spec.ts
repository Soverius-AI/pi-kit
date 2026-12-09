import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { CloudPlatform, WebCloudPlatform } from '@pi-kit/remote-platform';
import { CloudAccountStore } from '@pi-kit/remote-teams/api';
import { AddComputerPage } from './add-computer-page';

@Component({ template: '' })
class Blank {}

describe('AddComputerPage', () => {
  beforeEach(() => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        provideRouter([{ path: '**', component: Blank }]),
        { provide: CloudPlatform, useClass: WebCloudPlatform },
      ],
    });
  });

  it('stops the fast account refresh when the page goes away without its own close', async () => {
    const accounts = TestBed.inject(CloudAccountStore);
    const fixture = TestBed.createComponent(AddComputerPage);
    fixture.componentRef.setInput('team', '11111111-1111-4111-8111-111111111111');
    await fixture.whenStable();
    accounts.awaitComputer(true);
    fixture.destroy();
    expect(accounts.awaitingComputer()).toBe(false);
  });
});

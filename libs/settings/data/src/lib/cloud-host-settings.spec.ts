import { Component, inject } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ApiClient, appSettingsSettings, provideMockApi } from '@pi-kit/api';
import { CLOUD_HOST_POLICY_SETTING, type CloudHostLink } from '@pi-kit/remote-protocol';
import { CloudHostPolicy } from './cloud-host-settings';

@Component({ template: '' })
class PolicyHost {
  readonly policy = CloudHostPolicy.watch(inject(ApiClient).client, true);
}

@Component({ template: '' })
class HeldPolicyHost {
  readonly policy = CloudHostPolicy.held(inject(ApiClient).client, true);
}

describe('CloudHostPolicy', () => {
  const previous = window.piKit;
  const link: CloudHostLink = { origin: 'https://cloud.example.com', id: '6f1c2d3e-4b5a-4c6d-8e7f-9a0b1c2d3e4f' };
  const locked = {
    [CLOUD_HOST_POLICY_SETTING]: { policy: { roomsDisabled: true, attendantDisabled: false }, sync: 'current' },
  };
  const savedSettings = vi.fn<() => Promise<Record<string, unknown>>>();
  const getCloudLink = vi.fn<() => Promise<CloudHostLink | null>>();

  const open = () => {
    const fixture = TestBed.createComponent(PolicyHost);
    return { fixture, policy: fixture.componentInstance.policy };
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.resetAllMocks();
    savedSettings.mockResolvedValue({});
    TestBed.configureTestingModule({ providers: provideMockApi([[appSettingsSettings, savedSettings, () => []]]) });
    window.piKit = { getBackendUrl: async () => '', getCloudLink };
  });

  afterEach(() => {
    window.piKit = previous;
    vi.useRealTimers();
  });

  it('asks the backend nothing on a desktop that is not linked', async () => {
    getCloudLink.mockResolvedValue(null);
    const { policy } = open();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(getCloudLink).toHaveBeenCalledOnce();
    expect(savedSettings).not.toHaveBeenCalled();
    expect(policy.status()).toBeUndefined();
  });

  it('reads the policy of a linked desktop and keeps it current until the page closes', async () => {
    getCloudLink.mockResolvedValue(link);
    savedSettings.mockResolvedValue(locked);
    const { fixture, policy } = open();
    await vi.advanceTimersByTimeAsync(0);
    expect(policy.status()?.policy.roomsDisabled).toBe(true);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(savedSettings).toHaveBeenCalledTimes(3);
    fixture.destroy();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(savedSettings).toHaveBeenCalledTimes(3);
  });

  it('keeps the last policy while the backend does not answer', async () => {
    getCloudLink.mockResolvedValue(link);
    savedSettings.mockResolvedValueOnce(locked).mockRejectedValue(new Error('offline'));
    const { policy } = open();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(savedSettings).toHaveBeenCalledTimes(3);
    expect(policy.status()?.policy.roomsDisabled).toBe(true);
  });

  it('reads once where the app cannot ask the desktop, and follows only a computer that reports a policy', async () => {
    window.piKit = undefined;
    const first = open();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(savedSettings).toHaveBeenCalledOnce();
    expect(first.policy.status()).toBeUndefined();

    savedSettings.mockClear().mockResolvedValue(locked);
    const second = open();
    await vi.advanceTimersByTimeAsync(5000);
    expect(savedSettings).toHaveBeenCalledTimes(2);
    expect(second.policy.status()?.sync).toBe('current');
  });

  it('follows the link its owner reports, without asking the desktop itself', async () => {
    savedSettings.mockResolvedValue(locked);
    const fixture = TestBed.createComponent(HeldPolicyHost);
    const policy = fixture.componentInstance.policy;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(savedSettings).not.toHaveBeenCalled();

    policy.link(true);
    await vi.advanceTimersByTimeAsync(5000);
    expect(savedSettings).toHaveBeenCalledTimes(2);
    expect(policy.status()?.policy.roomsDisabled).toBe(true);

    savedSettings.mockClear();
    policy.link(false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(savedSettings).not.toHaveBeenCalled();
    expect(policy.status()).toBeUndefined();
    expect(getCloudLink).not.toHaveBeenCalled();

    fixture.destroy();
    policy.link(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(savedSettings).not.toHaveBeenCalled();
  });
});

import { deferNext } from '@pi-kit/testing';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  provideMockEntry,
  provideMockApi,
  roomChannelStatus,
  roomChannelConfirm,
  roomChannelBegin,
  roomChannelConfig,
  roomChannelTest,
  roomChannelSettings,
  roomChannelUnlink,
  roomChannelDisconnect,
} from '@pi-kit/api';
import type { Room, RoomChannelStatus } from '@pi-kit/protocol';
import { OpenRoomStore } from './open-room.store';
import { RoomPhoneStore } from './room-phone.store';

describe('room phone setup', () => {
  const room = signal<Room | undefined>(undefined);
  const status = vi.fn<() => Promise<RoomChannelStatus>>();
  const confirm = vi.fn();
  const forOwner = vi.fn();
  const config = vi.fn();
  const test = vi.fn();
  const begin = vi.fn();
  const settings = vi.fn();
  const unlink = vi.fn();
  const disconnect = vi.fn();
  const value: RoomChannelStatus = {
    channel: 'whatsapp',
    connection: 'connected',
    qr: null,
    error: null,
    binding: null,
    candidate: null,
    expiresAt: null,
    queued: 0,
    needsReview: 0,
    review: [],
  };

  function open(channel: RoomChannelStatus['channel'] = 'whatsapp') {
    const store = TestBed.inject(RoomPhoneStore);
    store.channel.set(channel);
    store.visible.set(true);
    TestBed.tick();
    return store;
  }

  async function pair(details = value) {
    status.mockResolvedValue(details);
    const store = open(details.channel);
    await vi.waitFor(() => expect(store.status()).toEqual(details));
    expect(await store.act('begin')).toBe(true);
    return store;
  }

  function reopen(store: RoomPhoneStore) {
    store.visible.set(false);
    TestBed.tick();
    store.visible.set(true);
    TestBed.tick();
  }

  let poll: () => void;

  beforeEach(() => {
    const interval = vi.spyOn(globalThis, 'setInterval');
    poll = () => {
      const callback = interval.mock.calls.find((call) => call[1] === 2500)?.[0];
      if (typeof callback !== 'function') throw new Error('Missing phone status poll.');
      callback();
    };
    vi.clearAllMocks();
    room.set({
      id: 'room-a',
      hostInstanceId: 'host-a',
      title: 'Personal',
      repository: 'repo',
      baseCommit: 'a'.repeat(40),
      createdAt: 1,
      waiting: 0,
    });
    status.mockResolvedValue(value);
    confirm.mockResolvedValue(value);
    config.mockResolvedValue({ ...value, appUrl: 'https://phone.example.test/' });
    test.mockResolvedValue(value);
    settings.mockResolvedValue(value);
    unlink.mockResolvedValue({ ...value, removedFromRoom: true });
    disconnect.mockResolvedValue({ ...value, connection: 'disconnected' });
    begin.mockImplementation(async () => ({ code: 'link-code', expiresAt: Date.now() + 600_000 }));
    TestBed.configureTestingModule({
      providers: [
        RoomPhoneStore,
        { provide: OpenRoomStore, useValue: { room } },
        ...provideMockApi([
          [roomChannelStatus, status, () => []],
          [roomChannelConfirm, confirm, (options) => [options.path, options.body]],
          [roomChannelBegin, begin, () => []],
          [roomChannelConfig, config, (options) => [options.path, options.body]],
          [roomChannelTest, test, (options) => [options.path]],
          [roomChannelSettings, settings, (options) => [options.path, options.body]],
          [roomChannelUnlink, unlink, (options) => [options.path]],
          [roomChannelDisconnect, disconnect, (options) => [options.path]],
        ]),
        provideMockEntry(forOwner),
      ],
    });
  });

  afterEach(() => vi.restoreAllMocks());

  it('waits for a slow status request instead of repeatedly invalidating its response', async () => {
    const { resolve } = deferNext<RoomChannelStatus>(status);
    const store = open();
    await vi.waitFor(() => expect(status).toHaveBeenCalledTimes(1));
    poll();
    poll();
    poll();
    expect(status).toHaveBeenCalledTimes(1);
    resolve(value);
    await vi.waitFor(() => expect(store.status()).toEqual(value));
    poll();
    await vi.waitFor(() => expect(status).toHaveBeenCalledTimes(2));
  });

  it('restores a live pairing challenge after closing the sidebar and returning to the same host and room', async () => {
    const store = await pair();
    room.set({ ...room()!, title: 'Renamed room' });
    TestBed.tick();
    expect(store.command()).toBe('/room-link link-code');
    const original = room()!;
    reopen(store);
    expect(store.command()).toBe('/room-link link-code');
    room.set({ ...original, hostInstanceId: 'different-host' });
    TestBed.tick();
    expect(store.command()).toBeUndefined();
    room.set(original);
    TestBed.tick();
    expect(store.command()).toBe('/room-link link-code');
    await vi.waitFor(() => expect(store.status()).toBeDefined());
    await store.act('test');
    reopen(store);
    expect(store.command()).toBeUndefined();
  });

  it.each([
    {
      channel: 'telegram',
      code: 'abcdef0123456789',
      command: '/room_link@MyRoomBot abcdef0123456789',
      link: 'https://t.me/MyRoomBot?startgroup=abcdef0123456789',
    },
  ] as const)(
    'expires the $channel command and any group link at the deadline',
    async ({ channel, code, command, link }) => {
      const now = vi.spyOn(Date, 'now').mockReturnValue(1000);
      begin.mockResolvedValueOnce({ code, expiresAt: 2000 });
      const details: RoomChannelStatus = { ...value, channel };
      if (channel === 'telegram') details.identity = { id: '123', username: 'MyRoomBot', name: 'Room assistant' };
      const store = await pair(details);
      expect(store.command()).toBe(command);
      expect(store.groupLink()).toBe(link);
      now.mockReturnValue(2000);
      poll();
      expect(store.command()).toBeUndefined();
      expect(store.groupLink()).toBeUndefined();
      expect(store.commandExpired()).toBe(true);
    },
  );

  it('fetches setup only when opened, from the room host, and requires explicit confirmation', async () => {
    const candidate = { group: 'group-a', groupName: 'Personal', sender: 'owner@lid', senderName: 'Owner' };
    status.mockResolvedValue({ ...value, candidate });
    const store = TestBed.inject(RoomPhoneStore);
    TestBed.tick();
    expect(status).not.toHaveBeenCalled();
    store.visible.set(true);
    TestBed.tick();
    await vi.waitFor(() => expect(store.status()?.candidate).toEqual(candidate));
    expect(forOwner).toHaveBeenCalledWith('host-a');
    expect(confirm).not.toHaveBeenCalled();
    await store.act('confirm');
    expect(confirm).toHaveBeenCalledWith(
      { roomId: 'room-a', channel: 'whatsapp' },
      { group: 'group-a', sender: 'owner@lid' },
    );
  });

  it('clears the link command when leaving a room', async () => {
    const store = await pair();
    expect(store.command()).toBe('/room-link link-code');
    room.set(undefined);
    TestBed.tick();
    expect(store.command()).toBeUndefined();
    expect(store.status()).toBeUndefined();
  });
  it('blocks an old credential form from targeting a new host before effects clear its draft', async () => {
    const { resolve, started } = deferNext<RoomChannelStatus>(status);
    const store = open('slack');
    await started;
    room.set({ ...room()!, id: 'room-b', hostInstanceId: 'host-b' });
    expect(await store.settings({ appToken: 'old-host-app', botToken: 'old-host-bot' })).toBe(false);
    expect(settings).not.toHaveBeenCalled();
    resolve({ ...value, channel: 'slack', qr: 'old-host-qr' });
    await Promise.resolve();
    await Promise.resolve();
    expect(store.status()?.qr).not.toBe('old-host-qr');
    TestBed.tick();
    await vi.waitFor(() => expect(forOwner).toHaveBeenLastCalledWith('host-b'));
  });
  it('fences pending responses and clears link commands when changing messaging channel', async () => {
    const store = await pair();
    expect(store.command()).toBe('/room-link link-code');
    const { resolve, started } = deferNext<RoomChannelStatus>(config);
    const saving = store.saveUrl('https://old.example.test/');
    await started;
    status.mockResolvedValue({ ...value, channel: 'slack' });
    store.channel.set('slack');
    TestBed.tick();
    await vi.waitFor(() => expect(store.status()?.channel).toBe('slack'));
    expect(store.command()).toBeUndefined();
    resolve({ ...value, appUrl: 'https://old.example.test/' });
    await saving;
    expect(store.status()?.channel).toBe('slack');
    expect(store.status()?.appUrl).toBeUndefined();
    await store.act('begin');
    expect(store.command()).toBe('!room-link link-code');
    await store.settings({ appToken: 'draft-app-token', botToken: 'draft-bot-token' });
    expect(settings).toHaveBeenCalledExactlyOnceWith(
      { roomId: 'room-a', channel: 'slack' },
      { values: { appToken: 'draft-app-token', botToken: 'draft-bot-token' } },
    );
  });
  it('saves private room links and requests an explicit phone round trip on the room host', async () => {
    const store = open();
    await vi.waitFor(() => expect(store.status()).toBeDefined());
    await store.saveUrl('https://phone.example.test/');
    expect(config).toHaveBeenCalledExactlyOnceWith(
      { roomId: 'room-a', channel: 'whatsapp' },
      { appUrl: 'https://phone.example.test/' },
    );
    expect(store.status()?.appUrl).toBe('https://phone.example.test/');
    await store.act('test');
    expect(test).toHaveBeenCalledExactlyOnceWith({ roomId: 'room-a', channel: 'whatsapp' });
    expect(forOwner).toHaveBeenLastCalledWith('host-a');
  });
  it('deletes the pending command and ignores an older status poll without touching host credentials or connectivity', async () => {
    const store = await pair();
    expect(store.command()).toBe('/room-link link-code');
    const { resolve: finish, started } = deferNext<RoomChannelStatus>(status);
    poll();
    await started;
    expect(await store.act('unlink')).toBe(true);
    expect(unlink).toHaveBeenCalledExactlyOnceWith({ roomId: 'room-a', channel: 'whatsapp' });
    expect(store.status()?.removedFromRoom).toBe(true);
    expect(store.command()).toBeUndefined();
    finish(value);
    await Promise.resolve();
    await Promise.resolve();
    expect(store.status()?.removedFromRoom).toBe(true);
    status.mockResolvedValue({ ...value, removedFromRoom: true });
    reopen(store);
    await vi.waitFor(() => expect(store.status()?.removedFromRoom).toBe(true));
    expect(store.command()).toBeUndefined();
    expect(disconnect).not.toHaveBeenCalled();
    expect(settings).not.toHaveBeenCalled();
  });

  it('purges a cached pairing when a current poll reports deletion and re-adds only after begin succeeds', async () => {
    const store = await pair();
    status.mockResolvedValue({ ...value, removedFromRoom: true });
    poll();
    await vi.waitFor(() => expect(store.status()?.removedFromRoom).toBe(true));
    reopen(store);
    expect(store.command()).toBeUndefined();
    await vi.waitFor(() => expect(store.status()?.removedFromRoom).toBe(true));
    begin.mockRejectedValueOnce(new Error('Link creation failed.'));
    expect(await store.act('begin')).toBe(false);
    expect(store.status()?.removedFromRoom).toBe(true);
    expect(store.command()).toBeUndefined();
    begin.mockResolvedValueOnce({ code: 'new-code', expiresAt: Date.now() + 600_000 });
    expect(await store.act('begin')).toBe(true);
    expect(store.status()?.removedFromRoom).toBe(false);
    expect(store.command()).toBe('/room-link new-code');
  });

  it('retains pending setup after deletion fails and fences a delayed delete response on a different host', async () => {
    const store = await pair();
    unlink.mockRejectedValueOnce(new Error('Delete denied.'));
    expect(await store.act('unlink')).toBe(false);
    expect(store.command()).toBe('/room-link link-code');
    expect(store.status()?.removedFromRoom).not.toBe(true);
    const { resolve: finish, started } = deferNext<RoomChannelStatus>(unlink);
    const deleting = store.act('unlink');
    await started;
    room.set({ ...room()!, hostInstanceId: 'host-b' });
    TestBed.tick();
    await vi.waitFor(() => expect(store.status()).toEqual(value));
    begin.mockResolvedValueOnce({ code: 'host-b-code', expiresAt: Date.now() + 600_000 });
    await store.act('begin');
    finish({ ...value, removedFromRoom: true });
    expect(await deleting).toBe(false);
    expect(store.command()).toBe('/room-link host-b-code');
    expect(store.status()?.removedFromRoom).toBe(false);
  });

  it('does not let an old host’s removed status purge the current host’s pairing command', async () => {
    const store = open();
    await vi.waitFor(() => expect(store.status()).toBeDefined());
    const { resolve: finish, started } = deferNext<RoomChannelStatus>(status);
    poll();
    await started;
    room.set({ ...room()!, hostInstanceId: 'host-b' });
    TestBed.tick();
    await vi.waitFor(() => expect(store.status()).toEqual(value));
    await store.act('begin');
    finish({ ...value, removedFromRoom: true });
    await Promise.resolve();
    await Promise.resolve();
    expect(store.command()).toBe('/room-link link-code');
    expect(store.status()?.removedFromRoom).toBe(false);
  });
});

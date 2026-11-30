import { ConflictException } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MobileDeviceDriver } from '@pi-kit/protocol';
import { DeviceControl } from './device-control';

describe('who operates a device', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function setup() {
    const control = new DeviceControl();
    const heard: MobileDeviceDriver[] = [];
    control.onChange((driver) => heard.push(driver));
    return { control, heard };
  }

  it('is a person while a finger is down and nobody once it lifts', () => {
    const { control, heard } = setup();
    expect(control.admit([{ kind: 'touch', phase: 'start', x: 0.1, y: 0.1 }])).toHaveLength(1);
    expect(control.driver).toBe('person');
    control.admit([{ kind: 'touch', phase: 'move', x: 0.2, y: 0.2 }]);
    control.admit([{ kind: 'touch', phase: 'end', x: 0.2, y: 0.2 }]);
    expect(control.driver).toBeNull();
    control.admit([{ kind: 'text', text: 'hi' }]);
    expect(heard).toEqual(['person', null]);
  });

  it('gives pi the device for an action, and a moment after it', async () => {
    const { control, heard } = setup();
    let during: MobileDeviceDriver = null;
    await control.act(async () => {
      during = control.driver;
      expect(control.admit([{ kind: 'text', text: 'dropped' }])).toEqual([]);
    });
    expect(during).toBe('agent');
    expect(control.driver).toBe('agent');
    expect(control.admit([{ kind: 'button', name: 'home' }])).toEqual([]);
    vi.advanceTimersByTime(control.lingerMs);
    expect(control.driver).toBeNull();
    expect(control.admit([{ kind: 'button', name: 'home' }])).toHaveLength(1);
    expect(heard).toEqual(['agent', null]);
  });

  it('lets pi wait for a finger that lifts in time', async () => {
    const { control } = setup();
    control.admit([{ kind: 'touch', phase: 'start', x: 0, y: 0 }]);
    const acted = control.act(async () => 'done');
    control.admit([{ kind: 'touch', phase: 'end', x: 0, y: 0 }]);
    await expect(acted).resolves.toBe('done');
  });

  it('refuses pi when the person keeps the finger down', async () => {
    const { control } = setup();
    control.admit([{ kind: 'touch', phase: 'start', x: 0, y: 0 }]);
    const acted = control.act(async () => 'done');
    const refused = expect(acted).rejects.toBeInstanceOf(ConflictException);
    await vi.advanceTimersByTimeAsync(control.waitMs);
    await refused;
    expect(control.driver).toBe('person');
  });

  it('ends a touch whose viewer went away', async () => {
    const { control } = setup();
    control.admit([{ kind: 'touch', phase: 'start', x: 0, y: 0 }]);
    control.letGo();
    expect(control.driver).toBeNull();
    await expect(control.act(async () => 1)).resolves.toBe(1);
  });

  it('keeps pi as the driver across the steps of one task and frees the device when its action fails', async () => {
    const { control, heard } = setup();
    await control.act(async () => undefined);
    vi.advanceTimersByTime(control.lingerMs - 1);
    await expect(
      control.act(async () => {
        throw new Error('the device refused');
      }),
    ).rejects.toThrow('the device refused');
    expect(heard).toEqual(['agent']);
    vi.advanceTimersByTime(control.lingerMs);
    expect(heard).toEqual(['agent', null]);
  });
});

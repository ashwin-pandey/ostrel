import type { InstallStatusInfo } from '@ostrel/ui';
import { describe, expect, it, vi } from 'vitest';
import { createExpiryReminder, REMINDER_ID, reminderText, type NotificationsPlugin } from './reminder';

const HOUR = 3_600_000;
const NOW = new Date('2026-12-01T12:00:00Z');

const info = (expiresInHours: number | null): InstallStatusInfo | null =>
  expiresInHours === null
    ? null
    : { level: 'ok', remainingMs: expiresInHours * HOUR, installedAt: NOW.getTime(), expiresAt: NOW.getTime() + expiresInHours * HOUR, method: 'profile' };

function fake(permission: 'granted' | 'denied' | 'notDetermined', answer = true) {
  const calls: string[] = [];
  let status = permission;
  const plugin = {
    getPermission: vi.fn(async () => ({ status })),
    requestPermission: vi.fn(async () => {
      calls.push('request');
      status = answer ? 'granted' : 'denied';
      return { granted: answer };
    }),
    schedule: vi.fn(async (options: Parameters<NotificationsPlugin['schedule']>[0]) => {
      calls.push(`schedule`);
      void options;
    }),
    cancel: vi.fn(async () => {
      calls.push('cancel');
    }),
  } satisfies NotificationsPlugin;
  return { plugin, calls };
}

const reminder = (status: () => Promise<InstallStatusInfo | null>, plugin: NotificationsPlugin) => createExpiryReminder({ installStatus: status, plugin, now: () => NOW });

describe('createExpiryReminder', () => {
  it('schedules one notification 24 h before the expiry', async () => {
    const f = fake('granted');
    expect(await reminder(async () => info(100), f.plugin).sync()).toBe('scheduled');
    expect(f.plugin.schedule).toHaveBeenCalledTimes(1);
    expect(f.plugin.schedule.mock.calls[0]?.[0]).toMatchObject({ id: REMINDER_ID, fireAt: new Date(NOW.getTime() + 76 * HOUR).toISOString() });
  });

  it('is off, and removes any pending notification, for a build with no profile', async () => {
    const f = fake('granted');
    expect(await reminder(async () => null, f.plugin).sync()).toBe('off');
    expect(f.calls).toEqual(['cancel']);
    expect(f.plugin.getPermission).not.toHaveBeenCalled(); // no profile: never even asks for permission
  });

  it('asks for permission once, when there is something to remind about, and schedules if it is given', async () => {
    const f = fake('notDetermined');
    expect(await reminder(async () => info(100), f.plugin).sync()).toBe('scheduled');
    expect(f.calls).toEqual(['request', 'schedule']);
  });

  it('respects a refusal: nothing is scheduled and it is not asked again', async () => {
    const f = fake('notDetermined', false);
    const r = reminder(async () => info(100), f.plugin);
    expect(await r.sync()).toBe('denied');
    expect(await r.sync()).toBe('denied');
    expect(f.plugin.requestPermission).toHaveBeenCalledTimes(1);
    expect(f.plugin.schedule).not.toHaveBeenCalled();
    const already = fake('denied');
    expect(await reminder(async () => info(100), already.plugin).sync()).toBe('denied');
    expect(already.plugin.requestPermission).not.toHaveBeenCalled();
  });

  it('a second sync for the same expiry does not schedule again (no pushing the time out on every foreground)', async () => {
    const f = fake('granted');
    const r = reminder(async () => info(10), f.plugin); // inside the last 24 h
    expect(await r.sync()).toBe('scheduled');
    expect(await r.sync()).toBe('unchanged');
    expect(f.plugin.schedule).toHaveBeenCalledTimes(1);
  });

  it('a newer profile moves the expiry: the reminder is replaced with the new time', async () => {
    const f = fake('granted');
    let hours = 30;
    const r = reminder(async () => info(hours), f.plugin);
    await r.sync();
    hours = 7 * 24;
    expect(await r.sync()).toBe('scheduled');
    expect(f.plugin.schedule).toHaveBeenCalledTimes(2);
    expect(f.plugin.schedule.mock.calls[1]?.[0].id).toBe(REMINDER_ID); // same id: the system replaces the old one
  });

  it('inside the last 24 h it fires shortly from now; with the expiry too close or past it removes the reminder', async () => {
    const f = fake('granted');
    await reminder(async () => info(10), f.plugin).sync();
    expect(f.plugin.schedule.mock.calls[0]?.[0].fireAt).toBe(new Date(NOW.getTime() + 10 * 60_000).toISOString());
    const g = fake('granted');
    expect(await reminder(async () => info(-2), g.plugin).sync()).toBe('off');
    expect(g.calls).toEqual(['cancel']);
  });

  it('never throws: a failing plugin or status lookup is reported as failed', async () => {
    const f = fake('granted');
    f.plugin.schedule.mockRejectedValue(new Error('boom'));
    expect(await reminder(async () => info(100), f.plugin).sync()).toBe('failed');
    expect(await reminder(async () => Promise.reject(new Error('x')), fake('granted').plugin).sync()).toBe('failed');
  });

  it('the words carry dates only: no Apple ID, team, bundle id or address', () => {
    const { title, body } = reminderText({ fireAt: 0, expiresAt: Date.parse('2026-12-05T20:33:31Z') });
    // the date is shown in the phone's own time zone
    expect(body).toContain(new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date('2026-12-05T20:33:31Z')));
    expect(body).toMatch(/\d{1,2} December/);
    for (const text of [title, body]) {
      expect(text).not.toMatch(/apple|team|bundle|@|https?:|[A-Z0-9]{10}/i);
    }
    expect(title.length).toBeLessThan(100);
    expect(body.length).toBeLessThan(300);
  });
});

import { registerPlugin } from '@capacitor/core';
import { planExpiryReminder, type ExpiryReminder } from '@ostrel/core';
import type { InstallStatusInfo } from '@ostrel/ui';

/** The native `Notifications` plugin (ios/App/App/NotificationsPlugin.swift): local notifications only. */
export interface NotificationsPlugin {
  getPermission(): Promise<{ status: 'granted' | 'denied' | 'notDetermined' }>;
  requestPermission(): Promise<{ granted: boolean }>;
  /** Replaces a pending notification with the same id. `fireAt` is an ISO date. */
  schedule(options: { id: string; fireAt: string; title: string; body: string }): Promise<void>;
  cancel(options: { id: string }): Promise<void>;
}

export const Notifications = registerPlugin<NotificationsPlugin>('Notifications');

export const REMINDER_ID = 'ostrel.install.expiry';

export type ReminderOutcome = 'scheduled' | 'unchanged' | 'off' | 'denied' | 'failed';

const dateText = (ms: number) => new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(ms));

/** The words of the reminder: dates only. It never names an Apple Account, team or bundle id (it has none to name). */
export function reminderText(plan: ExpiryReminder): { title: string; body: string } {
  return {
    title: 'Ostrel stops opening soon',
    body: `This install stops opening on ${dateText(plan.expiresAt)}. Refresh it before then, and make a backup first (More, Backup, Create backup).`,
  };
}

/**
 * Keeps one local notification in step with the install status: scheduled 24 h before the expiry, replaced when a newer
 * profile moves the expiry, removed for builds with no profile. Notification permission is asked for once, the first
 * time there is something to remind about (a sideloaded build, after the app has started); a refusal is respected and the
 * banner in the app still shows. It never throws: a reminder must not break the app.
 */
export function createExpiryReminder(opts: { installStatus: () => Promise<InstallStatusInfo | null>; plugin?: NotificationsPlugin; now?: () => Date }) {
  const plugin = opts.plugin ?? Notifications;
  const now = opts.now ?? (() => new Date());
  let scheduledFor: number | null = null;

  return {
    /** Call at start-up and each time the app comes to the foreground. */
    async sync(): Promise<ReminderOutcome> {
      try {
        const info = await opts.installStatus();
        const plan = info === null ? null : planExpiryReminder(now(), { level: info.level, remainingMs: info.remainingMs, installedAt: info.installedAt, expiresAt: info.expiresAt, method: info.method });
        if (plan === null) {
          scheduledFor = null;
          await plugin.cancel({ id: REMINDER_ID });
          return 'off';
        }
        let { status } = await plugin.getPermission();
        if (status === 'notDetermined') status = (await plugin.requestPermission()).granted ? 'granted' : 'denied';
        if (status !== 'granted') return 'denied';
        if (scheduledFor === plan.expiresAt) return 'unchanged'; // once per expiry per session: no pushing the time out on every foreground
        await plugin.schedule({ id: REMINDER_ID, fireAt: new Date(plan.fireAt).toISOString(), ...reminderText(plan) });
        scheduledFor = plan.expiresAt;
        return 'scheduled';
      } catch {
        return 'failed';
      }
    },
  };
}

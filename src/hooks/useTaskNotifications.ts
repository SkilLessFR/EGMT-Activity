import { useEffect } from "react";
import {
  fetchCompletions,
  fetchDailyTasks,
  fetchScheduledMaintenance,
} from "../api/client";
import { generateDailyOccurrences } from "../domain/dailySchedule";
import { generateScheduledDailyOccurrences } from "../domain/scheduledMaintenance";
import {
  evaluateTaskReminders,
  getReminderEvaluationDates,
} from "../domain/taskReminders";
import {
  getNotificationDeviceRole,
  getNotificationPermission,
  getPushSubscription,
  NOTIFICATION_PREF_KEY,
  showAppNotification,
  syncPushSubscriptionToServer,
} from "../notificationService";
import { getBucharestNowParts } from "../shared/timezone";

const NOTIFIED_OCCURRENCES_KEY = "egmt_activity_notified_occurrences";

function getNotifiedSet(): Set<string> {
  try {
    const raw = localStorage.getItem(NOTIFIED_OCCURRENCES_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? new Set(parsed.slice(-300)) : new Set();
  } catch {
    return new Set();
  }
}

function saveNotifiedSet(set: Set<string>): void {
  try {
    localStorage.setItem(
      NOTIFIED_OCCURRENCES_KEY,
      JSON.stringify(Array.from(set).slice(-300))
    );
  } catch {
    // Non-blocking
  }
}

export function useTaskNotifications(refreshTick: number): void {
  useEffect(() => {
    const role = getNotificationDeviceRole();
    if (role === "ineligible") return;
    if (getNotificationPermission() !== "granted") return;

    const alertsPref = localStorage.getItem(NOTIFICATION_PREF_KEY);
    if (alertsPref === "false") return;

    getPushSubscription()
      .then((sub) => {
        if (sub) {
          void syncPushSubscriptionToServer(role, sub.toJSON());
        }
      })
      .catch(() => {});

    let cancelled = false;

    const checkDueTasks = async () => {
      if (cancelled) return;
      if (getNotificationDeviceRole() === "ineligible") return;
      if (getNotificationPermission() !== "granted") return;
      if (localStorage.getItem(NOTIFICATION_PREF_KEY) === "false") return;

      try {
        const now = getBucharestNowParts();
        const evalDates = getReminderEvaluationDates(now.date);

        const [tasks, scheduled, ...completionBatches] = await Promise.all([
          fetchDailyTasks(),
          fetchScheduledMaintenance(),
          ...evalDates.map((d) => fetchCompletions({ date: d })),
        ]);
        if (cancelled) return;

        const completions = completionBatches.flat();
        const allOccs = evalDates.flatMap((evalDate) => [
          ...generateDailyOccurrences({
            tasks,
            selectedDate: evalDate,
            completions,
            nowDate: now.date,
            nowTime: now.time,
          }),
          ...generateScheduledDailyOccurrences({
            items: scheduled.items,
            logs: scheduled.logs,
            selectedDate: evalDate,
            nowDate: now.date,
            nowTime: now.time,
          }),
        ]);

        const reminders = evaluateTaskReminders({
          occurrences: allOccs,
          nowDate: now.date,
          nowTime: now.time,
          toleranceMinutes: 1,
        });

        const notified = getNotifiedSet();
        let changed = false;
        let triggeredPush = false;

        for (const r of reminders) {
          if (notified.has(r.dedupKey)) continue;
          notified.add(r.dedupKey);
          changed = true;
          await showAppNotification(r.title, {
            body: r.body,
            tag: r.dedupKey,
          });
          if (role === "desktop" && !triggeredPush) {
            triggeredPush = true;
            void fetch("/api/send-task-push").catch(() => {});
          }
        }

        if (changed) {
          saveNotifiedSet(notified);
        }
      } catch {
        // Non-blocking background check
      }
    };

    void checkDueTasks();
    const timer = window.setInterval(() => {
      void checkDueTasks();
    }, 30_000);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [refreshTick]);
}

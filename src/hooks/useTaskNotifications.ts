import { useEffect } from "react";
import {
  fetchCompletions,
  fetchDailyTasks,
  fetchScheduledMaintenance,
} from "../api/client";
import {
  filterOccurrencesForShiftTab,
  generateDailyOccurrences,
  getCurrentShiftTab,
  parseTimeToMinutes,
} from "../domain/dailySchedule";
import { generateScheduledDailyOccurrences } from "../domain/scheduledMaintenance";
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
    return Array.isArray(parsed) ? new Set(parsed.slice(-200)) : new Set();
  } catch {
    return new Set();
  }
}

function saveNotifiedSet(set: Set<string>): void {
  try {
    localStorage.setItem(
      NOTIFIED_OCCURRENCES_KEY,
      JSON.stringify(Array.from(set).slice(-200))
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

    // Ensure Web Push subscription stays synced for eligible devices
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
        const [tasks, completions, scheduled] = await Promise.all([
          fetchDailyTasks(),
          fetchCompletions({ date: now.date }),
          fetchScheduledMaintenance(),
        ]);
        if (cancelled) return;

        const daily = generateDailyOccurrences({
          tasks,
          selectedDate: now.date,
          completions,
          nowDate: now.date,
          nowTime: now.time,
        });
        const sched = generateScheduledDailyOccurrences({
          items: scheduled.items,
          logs: scheduled.logs,
          selectedDate: now.date,
          nowDate: now.date,
          nowTime: now.time,
        });

        const activeTab = getCurrentShiftTab(now.time);
        const shiftOccs = filterOccurrencesForShiftTab(
          [...daily, ...sched],
          activeTab
        );

        const nowMins = parseTimeToMinutes(now.time);
        const notified = getNotifiedSet();
        let changed = false;

        for (const occ of shiftOccs) {
          if (occ.status === "completed") continue;
          const schedMins = parseTimeToMinutes(occ.scheduledTime);
          const diff = nowMins - schedMins;
          if (diff >= 0 && diff <= 5 && !notified.has(occ.occurrenceId)) {
            notified.add(occ.occurrenceId);
            changed = true;
            await showAppNotification(`Task Due · ${occ.scheduledTime}`, {
              body: occ.taskTitle,
              tag: `task-${occ.occurrenceId}`,
            });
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

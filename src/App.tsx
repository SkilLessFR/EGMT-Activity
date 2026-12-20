import { useCallback, useEffect, useState } from "react";
import { fetchRoster } from "./api/client";
import { AdminPinModal } from "./components/AdminPinModal";
import { DailyTasksView } from "./components/DailyTasksView";
import { DowntimeView } from "./components/DowntimeView";
import { Header, type AppSection } from "./components/Header";
import { HistoryView } from "./components/HistoryView";
import { NotificationsModal } from "./components/NotificationsModal";
import { RosterModal } from "./components/RosterModal";
import { ScheduledMaintenanceView } from "./components/ScheduledMaintenanceView";
import { ToastProvider } from "./components/ui/Toast";
import { useTaskNotifications } from "./hooks/useTaskNotifications";
import {
  getNotificationDeviceRole,
  getNotificationPermission,
  NOTIFICATION_PREF_KEY,
} from "./notificationService";
import { getBucharestDate } from "./shared/timezone";
import type { RosterData } from "./shared/types";

export default function App() {
  const [activeSection, setActiveSection] = useState<AppSection>("daily");
  const [rosterModalOpen, setRosterModalOpen] = useState(false);
  const [notificationsModalOpen, setNotificationsModalOpen] = useState(false);
  const [adminModalOpen, setAdminModalOpen] = useState(false);
  const [isAdmin, setIsAdmin] = useState(false);
  const [notifRefreshTick, setNotifRefreshTick] = useState(0);

  useTaskNotifications(notifRefreshTick);

  const notificationsActive =
    getNotificationDeviceRole() !== "ineligible" &&
    getNotificationPermission() === "granted" &&
    localStorage.getItem(NOTIFICATION_PREF_KEY) !== "false";

  const currentMonthKey = getBucharestDate().slice(0, 7);
  const [rosterCache, setRosterCache] = useState<Record<string, RosterData | null>>({});

  useEffect(() => {
    let cancelled = false;
    fetchRoster(currentMonthKey)
      .then((roster) => {
        if (!cancelled) {
          setRosterCache((prev) => ({ ...prev, [currentMonthKey]: roster }));
        }
      })
      .catch(() => {
        // Individual views handle roster fetch errors gracefully
      });
    return () => {
      cancelled = true;
    };
  }, [currentMonthKey]);

  const handleRosterLoaded = useCallback((monthKey: string, roster: RosterData | null) => {
    setRosterCache((prev) => ({ ...prev, [monthKey]: roster }));
  }, []);

  const handleRosterUploaded = useCallback((roster: RosterData, monthKey: string) => {
    setRosterCache((prev) => ({ ...prev, [monthKey]: roster }));
  }, []);

  const currentRoster = rosterCache[currentMonthKey] ?? null;

  return (
    <ToastProvider>
      <div className="min-h-screen bg-canvas text-zinc-100">
        <Header
          activeSection={activeSection}
          onSelectSection={setActiveSection}
          roster={currentRoster}
          rosterMonthKey={currentMonthKey}
          onOpenRosterModal={() => setRosterModalOpen(true)}
          onOpenNotificationsModal={() => setNotificationsModalOpen(true)}
          notificationsActive={notificationsActive}
          isAdmin={isAdmin}
          onOpenAdminModal={() => setAdminModalOpen(true)}
        />

        <main className="mx-auto max-w-6xl px-4 pb-24 pt-3 sm:px-6 sm:pt-5 md:pb-12">
          {activeSection === "daily" && (
            <DailyTasksView
              rosterCache={rosterCache}
              onRosterLoaded={handleRosterLoaded}
              onOpenRosterModal={() => setRosterModalOpen(true)}
              isAdmin={isAdmin}
            />
          )}
          {activeSection === "scheduled" && (
            <ScheduledMaintenanceView
              roster={currentRoster}
              onOpenRosterModal={() => setRosterModalOpen(true)}
              isAdmin={isAdmin}
            />
          )}
          {activeSection === "downtime" && (
            <DowntimeView
              rosterCache={rosterCache}
              onRosterLoaded={handleRosterLoaded}
              onOpenRosterModal={() => setRosterModalOpen(true)}
            />
          )}
          {activeSection === "history" && (
            <HistoryView roster={currentRoster} isAdmin={isAdmin} />
          )}
        </main>

        <RosterModal
          isOpen={rosterModalOpen}
          onClose={() => setRosterModalOpen(false)}
          currentRoster={currentRoster}
          onRosterUploaded={handleRosterUploaded}
        />

        <NotificationsModal
          isOpen={notificationsModalOpen}
          onClose={() => setNotificationsModalOpen(false)}
          onStatusChange={() => setNotifRefreshTick((t) => t + 1)}
        />

        <AdminPinModal
          isOpen={adminModalOpen}
          isAdmin={isAdmin}
          onClose={() => setAdminModalOpen(false)}
          onUnlock={() => setIsAdmin(true)}
          onLock={() => setIsAdmin(false)}
        />
      </div>
    </ToastProvider>
  );
}

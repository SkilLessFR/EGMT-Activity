import { useEffect, useState } from "react";
import {
  AlertCircle,
  Bell,
  BellOff,
  CheckCircle2,
  Monitor,
  Send,
  Smartphone,
} from "lucide-react";
import {
  clearWorkPhoneIdentity,
  getIosPwaStatus,
  getNotificationDeviceRole,
  getNotificationPermission,
  getPushSubscription,
  markDeviceAsWorkPhone,
  NOTIFICATION_PREF_KEY,
  type NotificationDeviceRole,
  removePushSubscriptionFromServer,
  requestNotificationPermission,
  showAppNotification,
  syncPushSubscriptionToServer,
  triggerRemoteTestPush,
} from "../notificationService";
import { Modal } from "./ui/Modal";
import { Button, inputClassName } from "./ui/Primitives";
import { useToast } from "./ui/Toast";

interface NotificationsModalProps {
  isOpen: boolean;
  onClose: () => void;
  onStatusChange?: () => void;
}

export function NotificationsModal({
  isOpen,
  onClose,
  onStatusChange,
}: NotificationsModalProps) {
  const { showToast } = useToast();
  const [role, setRole] = useState<NotificationDeviceRole>(() =>
    getNotificationDeviceRole()
  );
  const [permission, setPermission] = useState<
    NotificationPermission | "unsupported"
  >(() => getNotificationPermission());
  const [iosStatus, setIosStatus] = useState(() => getIosPwaStatus());
  const [alertsEnabled, setAlertsEnabled] = useState<boolean>(() => {
    const saved = localStorage.getItem(NOTIFICATION_PREF_KEY);
    return saved !== null ? saved === "true" : true;
  });
  const [pinInput, setPinInput] = useState("");
  const [pinError, setPinError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setRole(getNotificationDeviceRole());
    setPermission(getNotificationPermission());
    setIosStatus(getIosPwaStatus());
    setPinInput("");
    setPinError(null);
  }, [isOpen]);

  const handleMarkWorkPhone = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!markDeviceAsWorkPhone(pinInput)) {
      setPinError("Incorrect PIN.");
      return;
    }
    setPinError(null);
    setPinInput("");
    setRole("work_phone");
    onStatusChange?.();
    showToast({
      tone: "success",
      title: "Work Phone identity enabled",
      description: "You can now enable notifications on this device.",
    });
  };

  const handleRemoveWorkPhone = async () => {
    setBusy(true);
    try {
      const sub = await getPushSubscription();
      if (sub) {
        await removePushSubscriptionFromServer(sub.endpoint);
        await sub.unsubscribe().catch(() => {});
      }
    } finally {
      clearWorkPhoneIdentity();
      setRole(getNotificationDeviceRole());
      setBusy(false);
      onStatusChange?.();
      showToast({ tone: "success", title: "Work Phone identity removed" });
    }
  };

  const handleEnable = async () => {
    setBusy(true);
    try {
      const result = await requestNotificationPermission();
      setPermission(result);
      setIosStatus(getIosPwaStatus());
      if (result === "granted") {
        setAlertsEnabled(true);
        localStorage.setItem(NOTIFICATION_PREF_KEY, "true");
        onStatusChange?.();
        showToast({ tone: "success", title: "Notifications enabled" });
      } else {
        showToast({
          tone: "error",
          title: "Notifications blocked",
          description: "Allow notifications in your browser settings.",
        });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleToggleAlerts = async () => {
    const next = !alertsEnabled;
    setAlertsEnabled(next);
    localStorage.setItem(NOTIFICATION_PREF_KEY, String(next));
    if (role === "desktop" || role === "work_phone") {
      const sub = await getPushSubscription();
      if (sub) {
        if (next) {
          await syncPushSubscriptionToServer(role, sub.toJSON());
        } else {
          await removePushSubscriptionFromServer(sub.endpoint);
        }
      }
    }
    onStatusChange?.();
  };

  const handleSendTest = async () => {
    setBusy(true);
    try {
      const localOk = await showAppNotification("EGMT Activity Test", {
        body:
          role === "work_phone"
            ? "Work Phone notifications are working."
            : "Desktop notifications are working.",
        tag: `egmt-test-${Date.now()}`,
      });

      const sub = await getPushSubscription();
      if (sub && (role === "desktop" || role === "work_phone")) {
        await syncPushSubscriptionToServer(role, sub.toJSON());
        await triggerRemoteTestPush(sub.endpoint, role === "desktop");
      } else if (role === "desktop") {
        await triggerRemoteTestPush(undefined, true);
      }

      if (localOk) {
        showToast({ tone: "success", title: "Test notification sent" });
      } else {
        showToast({
          tone: "error",
          title: "Could not display notification",
          description: "Check browser notification permissions.",
        });
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Notifications"
      subtitle="Task due alerts for Desktop & Work Phone"
      icon={<Bell className="h-4 w-4" />}
      maxWidthClass="max-w-md"
    >
      <div className="space-y-4">
        {/* Device identity banner */}
        <div className="flex items-center justify-between gap-3 rounded-xl border border-white/[0.08] bg-white/[0.03] px-3.5 py-2.5">
          <div className="flex items-center gap-2.5">
            {role === "desktop" ? (
              <Monitor className="h-4 w-4 text-emerald-400" />
            ) : (
              <Smartphone
                className={`h-4 w-4 ${
                  role === "work_phone" ? "text-emerald-400" : "text-zinc-400"
                }`}
              />
            )}
            <div>
              <div className="text-xs font-semibold text-zinc-100">
                {role === "desktop"
                  ? "Desktop Browser"
                  : role === "work_phone"
                    ? "Work Phone"
                    : "Personal Mobile"}
              </div>
              <div className="text-[11px] text-zinc-400">
                {role === "ineligible"
                  ? "Notifications restricted to Desktop & Work Phone"
                  : "Eligible for task notifications"}
              </div>
            </div>
          </div>
          {role === "work_phone" && (
            <button
              type="button"
              onClick={() => void handleRemoveWorkPhone()}
              disabled={busy}
              className="text-[11px] text-zinc-400 underline hover:text-zinc-200 disabled:opacity-50"
            >
              Unlink
            </button>
          )}
        </div>

        {/* Personal phone -> allow setting as Work Phone with PIN */}
        {role === "ineligible" ? (
          <form
            onSubmit={handleMarkWorkPhone}
            className="space-y-3 rounded-xl border border-white/[0.08] bg-white/[0.02] p-3.5"
          >
            <p className="text-xs leading-relaxed text-zinc-300">
              Notifications are only delivered to desktop computers and the
              designated Work Phone. Enter the admin PIN to register this
              device as the Work Phone.
            </p>
            <div>
              <label className="mb-1 block text-xs font-medium text-zinc-300">
                Work Phone PIN
              </label>
              <input
                type="password"
                inputMode="numeric"
                value={pinInput}
                onChange={(e) => {
                  setPinInput(e.target.value);
                  setPinError(null);
                }}
                placeholder="Enter PIN"
                className={inputClassName}
              />
              {pinError && (
                <p className="mt-1 text-xs text-red-400">{pinError}</p>
              )}
            </div>
            <div className="flex justify-end">
              <Button type="submit" variant="primary" disabled={!pinInput}>
                Set as Work Phone
              </Button>
            </div>
          </form>
        ) : iosStatus.isIos && !iosStatus.isStandalone ? (
          <div className="flex items-start gap-2.5 rounded-xl border border-amber-500/20 bg-amber-500/10 p-3 text-xs text-amber-200">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
            <span>{iosStatus.statusMessage}</span>
          </div>
        ) : permission === "unsupported" ? (
          <div className="flex items-start gap-2.5 rounded-xl border border-white/[0.08] bg-white/[0.03] p-3 text-xs text-zinc-400">
            <BellOff className="mt-0.5 h-4 w-4 shrink-0" />
            <span>Notifications are not supported by this browser.</span>
          </div>
        ) : permission !== "granted" ? (
          <div className="space-y-3">
            {permission === "denied" && (
              <div className="flex items-start gap-2.5 rounded-xl border border-red-500/20 bg-red-500/10 p-3 text-xs text-red-200">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
                <span>
                  Notifications are blocked in your browser settings. Enable
                  site notifications and try again.
                </span>
              </div>
            )}
            <Button
              variant="primary"
              onClick={() => void handleEnable()}
              disabled={busy}
              className="w-full"
            >
              <Bell className="h-4 w-4" />
              <span>Enable Notifications</span>
            </Button>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="flex items-center justify-between rounded-xl border border-emerald-500/20 bg-emerald-500/10 px-3.5 py-2.5">
              <div className="flex items-center gap-2 text-xs font-medium text-emerald-300">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                <span>Browser permission granted</span>
              </div>
              <button
                type="button"
                onClick={() => void handleToggleAlerts()}
                className={`rounded-md px-2.5 py-1 text-xs font-semibold transition ${
                  alertsEnabled
                    ? "bg-emerald-500/20 text-emerald-200 hover:bg-emerald-500/30"
                    : "bg-white/[0.06] text-zinc-400 hover:text-zinc-200"
                }`}
              >
                {alertsEnabled ? "Alerts On" : "Alerts Off"}
              </button>
            </div>

            <Button
              variant="secondary"
              onClick={() => void handleSendTest()}
              disabled={busy}
              className="w-full"
            >
              <Send className="h-4 w-4" />
              <span>Send Test Notification</span>
            </Button>
          </div>
        )}
      </div>
    </Modal>
  );
}

import { VAPID_PUBLIC_KEY, urlBase64ToUint8Array } from "./vapidConfig";

export type NotificationDeviceRole = "desktop" | "work_phone" | "ineligible";

export interface IosPwaStatus {
  isIos: boolean;
  isStandalone: boolean;
  canPrompt: boolean;
  statusMessage: string;
}

export const NOTIFICATION_PREF_KEY = "egmt_activity_notifications_enabled";
export const WORK_PHONE_IDENTITY_KEY = "egmt_activity_work_phone_identity";
export const WORK_PHONE_PIN = "2026";

export function isMobileDevice(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent || "";
  const isTouchMac =
    navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1;
  return (
    /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(ua) ||
    isTouchMac
  );
}

export function isWorkPhoneMarked(): boolean {
  if (typeof localStorage === "undefined") return false;
  return localStorage.getItem(WORK_PHONE_IDENTITY_KEY) === "true";
}

export function getNotificationDeviceRole(): NotificationDeviceRole {
  if (!isMobileDevice()) {
    return "desktop";
  }
  if (isWorkPhoneMarked()) {
    return "work_phone";
  }
  return "ineligible";
}

export function markDeviceAsWorkPhone(pin: string): boolean {
  if (pin.trim() !== WORK_PHONE_PIN) {
    return false;
  }
  localStorage.setItem(WORK_PHONE_IDENTITY_KEY, "true");
  return true;
}

export function clearWorkPhoneIdentity(): void {
  localStorage.removeItem(WORK_PHONE_IDENTITY_KEY);
}

export function isNotificationSupported(): boolean {
  if (typeof window === "undefined" || typeof navigator === "undefined") {
    return false;
  }
  return "Notification" in window && "serviceWorker" in navigator;
}

export function getIosPwaStatus(): IosPwaStatus {
  if (typeof window === "undefined" || typeof navigator === "undefined") {
    return {
      isIos: false,
      isStandalone: false,
      canPrompt: false,
      statusMessage: "",
    };
  }

  const ua = navigator.userAgent || "";
  const isIos =
    /iPad|iPhone|iPod/.test(ua) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

  const isStandalone =
    window.matchMedia("(display-mode: standalone)").matches ||
    (navigator as unknown as { standalone?: boolean }).standalone === true;

  if (isIos && !isStandalone) {
    return {
      isIos: true,
      isStandalone: false,
      canPrompt: false,
      statusMessage:
        "iOS requires adding this app to your Home Screen before enabling notifications: tap Share, choose 'Add to Home Screen', and open it from your Home Screen.",
    };
  }

  return {
    isIos,
    isStandalone,
    canPrompt: isNotificationSupported(),
    statusMessage: isIos
      ? "Running as iOS Home Screen PWA. Ready for push notifications."
      : "Ready for push notifications.",
  };
}

export function getNotificationPermission(): NotificationPermission | "unsupported" {
  if (typeof window === "undefined" || !("Notification" in window)) {
    return "unsupported";
  }
  return Notification.permission;
}

export async function registerServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) {
    return null;
  }
  try {
    return await navigator.serviceWorker.register("/sw.js", { scope: "/" });
  } catch {
    return null;
  }
}

export async function getPushSubscription(): Promise<PushSubscription | null> {
  if (!isNotificationSupported() || !("PushManager" in window)) {
    return null;
  }
  try {
    const reg =
      (await navigator.serviceWorker.getRegistration("/")) ??
      (await registerServiceWorker());
    if (!reg) return null;
    await navigator.serviceWorker.ready;
    const existing = await reg.pushManager.getSubscription();
    if (existing) return existing;

    const appServerKey = urlBase64ToUint8Array(VAPID_PUBLIC_KEY);
    return await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: appServerKey.buffer as ArrayBuffer,
    });
  } catch {
    return null;
  }
}

export async function syncPushSubscriptionToServer(
  role: "desktop" | "work_phone",
  subscription: PushSubscriptionJSON
): Promise<boolean> {
  try {
    const res = await fetch("/api/push-subscribe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ deviceRole: role, subscription }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function removePushSubscriptionFromServer(
  endpoint: string
): Promise<void> {
  try {
    await fetch("/api/push-subscribe", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ endpoint }),
    });
  } catch {
    // Non-blocking
  }
}

export async function showAppNotification(
  title: string,
  options?: NotificationOptions
): Promise<boolean> {
  const role = getNotificationDeviceRole();
  if (role === "ineligible") return false;
  if (!isNotificationSupported() || Notification.permission !== "granted") {
    return false;
  }

  try {
    const reg = await navigator.serviceWorker.getRegistration("/");
    if (reg?.active) {
      reg.active.postMessage({
        type: "SHOW_NOTIFICATION",
        title,
        options: {
          icon: "/icons/icon-192.png",
          badge: "/icons/icon-192.png",
          ...options,
        },
      });
      return true;
    }
    if (reg) {
      await reg.showNotification(title, {
        icon: "/icons/icon-192.png",
        badge: "/icons/icon-192.png",
        ...options,
      });
      return true;
    }
    new Notification(title, {
      icon: "/icons/icon-192.png",
      ...options,
    });
    return true;
  } catch {
    try {
      new Notification(title, {
        icon: "/icons/icon-192.png",
        ...options,
      });
      return true;
    } catch {
      return false;
    }
  }
}

export async function requestNotificationPermission(): Promise<NotificationPermission> {
  if (!isNotificationSupported()) {
    return "denied";
  }
  const role = getNotificationDeviceRole();
  if (role === "ineligible") {
    return "denied";
  }

  void registerServiceWorker();

  let permission: NotificationPermission;
  try {
    permission = await Notification.requestPermission();
  } catch {
    permission = await new Promise<NotificationPermission>((resolve) => {
      Notification.requestPermission((status) => resolve(status));
    });
  }

  if (permission === "granted") {
    localStorage.setItem(NOTIFICATION_PREF_KEY, "true");
    const sub = await getPushSubscription();
    if (sub) {
      await syncPushSubscriptionToServer(role, sub.toJSON());
    }
    await showAppNotification("Notifications Enabled", {
      body:
        role === "work_phone"
          ? "Work Phone registered. Due task alerts will be delivered here."
          : "Desktop notifications active for EGMT Activity.",
      tag: "egmt-activity-welcome",
    });
  }

  return permission;
}

export async function triggerRemoteTestPush(
  endpoint?: string,
  includeWorkPhone = false
): Promise<boolean> {
  try {
    const res = await fetch("/api/send-task-push", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        isManualTest: true,
        taskTitle: "EGMT Activity Test Alert",
        body: "Push notifications are active on this device.",
        ...(endpoint ? { endpoint } : {}),
        ...(includeWorkPhone ? { includeWorkPhone: true } : {}),
      }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

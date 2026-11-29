import { buildPushPayload } from "@block65/webcrypto-web-push";

export const VAPID_KEYS = {
  subject: "mailto:admin@egmt-activity.pages.dev",
  publicKey:
    "BLgaSxkfu5UqfrZqJfz-CJUXtQbvcunXG1jl3GujhUm0v3S2twXUxuh9OEPAukfuaEXFMdo6WcpdONrldij5xxw",
  privateKey: "C_rn6wqd-ObY_5WfFk-J5_OZn4QReNAmQwfm3JNntro",
};

export type AllowedPushDeviceRole = "desktop" | "work_phone";

export interface StoredDeviceSubscription {
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
  deviceRole: AllowedPushDeviceRole;
  userAgent?: string;
  updatedAt: string;
}

export interface PushNotificationData {
  title: string;
  body: string;
  icon?: string;
  badge?: string;
  tag?: string;
  data?: Record<string, unknown>;
}

export async function dispatchWebPushToTargets(
  subscriptions: StoredDeviceSubscription[],
  notification: PushNotificationData
): Promise<{
  delivered: number;
  failed: number;
  expiredEndpoints: string[];
}> {
  const eligible = subscriptions.filter(
    (s) =>
      (s.deviceRole === "desktop" || s.deviceRole === "work_phone") &&
      typeof s.endpoint === "string" &&
      s.keys?.p256dh &&
      s.keys?.auth
  );

  let delivered = 0;
  let failed = 0;
  const expiredEndpoints: string[] = [];

  for (const sub of eligible) {
    try {
      const payload = await buildPushPayload(
        {
          data: JSON.stringify({
            title: notification.title,
            body: notification.body,
            icon: notification.icon || "/icons/icon-192.png",
            badge: notification.badge || "/icons/icon-192.png",
            tag: notification.tag || `egmt-activity-${Date.now()}`,
            data: notification.data || { url: "/" },
          }),
          options: {
            urgency: "high",
            ttl: 86400,
          },
        },
        {
          endpoint: sub.endpoint,
          expirationTime: null,
          keys: sub.keys,
        },
        VAPID_KEYS
      );

      const headers: Record<string, string> = {
        ...payload.headers,
        urgency: "high",
        "apns-priority": "10",
        "apns-push-type": "alert",
      };

      const res = await fetch(sub.endpoint, {
        method: "POST",
        headers,
        body: payload.body as unknown as BodyInit,
      });

      if (res.ok || res.status === 201 || res.status === 202) {
        delivered++;
      } else {
        failed++;
        if (res.status === 404 || res.status === 410) {
          expiredEndpoints.push(sub.endpoint);
        }
      }
    } catch {
      failed++;
    }
  }

  return { delivered, failed, expiredEndpoints };
}

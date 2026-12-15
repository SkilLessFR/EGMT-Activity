import type { PagesFunction } from "@cloudflare/workers-types";
import { errorResponse, jsonResponse, parseJsonBody } from "./_lib/http";
import { type Env, KV_KEYS } from "./_lib/kv";
import type {
  AllowedPushDeviceRole,
  StoredDeviceSubscription,
} from "./_webPush";

async function readSubscriptions(
  kv: Env["EGMT_ACTIVIT"]
): Promise<StoredDeviceSubscription[]> {
  const stored = await kv.get<StoredDeviceSubscription[]>(
    KV_KEYS.pushSubscriptions,
    "json"
  );
  return Array.isArray(stored) ? stored : [];
}

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const subs = await readSubscriptions(context.env.EGMT_ACTIVIT);
  const desktopCount = subs.filter((s) => s.deviceRole === "desktop").length;
  const workPhoneCount = subs.filter((s) => s.deviceRole === "work_phone").length;
  return jsonResponse({
    total: subs.length,
    desktopCount,
    workPhoneCount,
  });
};

export const onRequestPost: PagesFunction<Env> = async (context) => {
  const parsed = await parseJsonBody<Record<string, unknown>>(context.request);
  if (!parsed.ok) return parsed.response;

  const { deviceRole, subscription } = parsed.data;
  if (deviceRole !== "desktop" && deviceRole !== "work_phone") {
    return errorResponse(
      "Notifications are only permitted for 'desktop' or 'work_phone' devices",
      400
    );
  }

  const sub = subscription as
    | { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } }
    | undefined;
  if (
    !sub ||
    typeof sub.endpoint !== "string" ||
    !sub.endpoint.trim() ||
    typeof sub.keys?.p256dh !== "string" ||
    !sub.keys.p256dh ||
    typeof sub.keys?.auth !== "string" ||
    !sub.keys.auth
  ) {
    return errorResponse("Invalid Web Push subscription payload", 400);
  }

  const kv = context.env.EGMT_ACTIVIT;
  const existing = await readSubscriptions(kv);
  const entry: StoredDeviceSubscription = {
    endpoint: sub.endpoint.trim(),
    keys: {
      p256dh: sub.keys.p256dh,
      auth: sub.keys.auth,
    },
    deviceRole: deviceRole as AllowedPushDeviceRole,
    userAgent: context.request.headers.get("user-agent") ?? undefined,
    updatedAt: new Date().toISOString(),
  };

  const next = [
    ...existing.filter((s) => s.endpoint !== entry.endpoint),
    entry,
  ];
  await kv.put(KV_KEYS.pushSubscriptions, JSON.stringify(next));

  return jsonResponse({ ok: true, deviceRole: entry.deviceRole }, 200);
};

export const onRequestDelete: PagesFunction<Env> = async (context) => {
  const parsed = await parseJsonBody<Record<string, unknown>>(context.request);
  if (!parsed.ok) return parsed.response;

  const endpoint =
    typeof parsed.data.endpoint === "string" ? parsed.data.endpoint.trim() : "";
  if (!endpoint) {
    return errorResponse("endpoint is required", 400);
  }

  const kv = context.env.EGMT_ACTIVIT;
  const existing = await readSubscriptions(kv);
  const next = existing.filter((s) => s.endpoint !== endpoint);
  await kv.put(KV_KEYS.pushSubscriptions, JSON.stringify(next));

  return jsonResponse({ ok: true, removed: existing.length - next.length }, 200);
};

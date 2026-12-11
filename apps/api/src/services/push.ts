import webpush from "web-push";

export function isPushConfigured() {
  return Boolean(process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY);
}

export function getPushPublicKey() {
  return process.env.VAPID_PUBLIC_KEY || null;
}

export async function sendPush(subscription: { endpoint: string; p256dh: string; auth: string }, payload: unknown) {
  if (!isPushConfigured()) throw new Error("VAPID push credentials are not configured");
  webpush.setVapidDetails(
    process.env.VAPID_SUBJECT || "mailto:admin@localhost",
    process.env.VAPID_PUBLIC_KEY!,
    process.env.VAPID_PRIVATE_KEY!
  );
  await webpush.sendNotification(
    { endpoint: subscription.endpoint, keys: { p256dh: subscription.p256dh, auth: subscription.auth } },
    JSON.stringify(payload)
  );
}

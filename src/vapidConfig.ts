export const VAPID_PUBLIC_KEY =
  "BLgaSxkfu5UqfrZqJfz-CJUXtQbvcunXG1jl3GujhUm0v3S2twXUxuh9OEPAukfuaEXFMdo6WcpdONrldij5xxw";

export function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; i++) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

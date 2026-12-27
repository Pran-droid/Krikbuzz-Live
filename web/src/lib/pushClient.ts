import { api } from './api';
import { BallMessage } from './types';

const LOCAL_ALERTS_KEY = 'krikbuzz_wicket_alerts_v1';

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

function keysMatch(a: ArrayBuffer | null, b: Uint8Array): boolean {
  if (!a) return false;
  const bytesA = new Uint8Array(a);
  if (bytesA.length !== b.length) return false;
  for (let i = 0; i < bytesA.length; i++) {
    if (bytesA[i] !== b[i]) return false;
  }
  return true;
}

export function isPushSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'Notification' in window &&
    ('serviceWorker' in navigator || 'Notification' in window)
  );
}

export async function registerServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) {
    return null;
  }
  try {
    return await navigator.serviceWorker.register('/sw.js');
  } catch {
    return null;
  }
}

export async function getAlertsEnabledState(): Promise<boolean> {
  if (typeof window === 'undefined' || !('Notification' in window)) return false;
  if (Notification.permission !== 'granted') return false;
  try {
    if (localStorage.getItem(LOCAL_ALERTS_KEY) === '1') return true;
  } catch {
    // ignore
  }
  if ('serviceWorker' in navigator && 'PushManager' in window) {
    try {
      const reg = await navigator.serviceWorker.getRegistration();
      const sub = reg ? await reg.pushManager.getSubscription() : null;
      return Boolean(sub);
    } catch {
      return false;
    }
  }
  return false;
}

async function showBrowserNotification(
  title: string,
  body: string,
  tag: string,
): Promise<void> {
  if (typeof window === 'undefined' || !('Notification' in window)) return;
  if (Notification.permission !== 'granted') return;

  try {
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg?.active) {
        await reg.showNotification(title, {
          body,
          icon: '/icons/icon-192.png',
          badge: '/icons/icon-192.png',
          tag,
          renotify: false,
          data: { url: '/' },
        } as NotificationOptions);
        return;
      }
    }
  } catch {
    // Fallback to window Notification API below
  }

  try {
    new Notification(title, {
      body,
      icon: '/icons/icon-192.png',
      tag,
    });
  } catch {
    // Ignore restricted environments
  }
}

export async function enableWicketPushNotifications(
  token?: string | null,
): Promise<{ mode: 'web-push' | 'browser-alerts'; detail: string }> {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    throw new Error('Notifications are not supported in this browser.');
  }

  if (Notification.permission === 'denied') {
    throw new Error(
      'Notifications are blocked in your browser site settings. Click the lock icon next to the URL and set Notifications to Allow.',
    );
  }

  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    throw new Error('Notification permission was not granted.');
  }

  try {
    localStorage.setItem(LOCAL_ALERTS_KEY, '1');
  } catch {
    // ignore
  }

  let webPushOk = false;
  let pushErrorMsg = '';

  if ('serviceWorker' in navigator && 'PushManager' in window) {
    try {
      await registerServiceWorker();
      const reg = await navigator.serviceWorker.ready;
      const { publicKey } = await api.getVapidPublicKey();
      const appKeyBytes = urlBase64ToUint8Array(publicKey);

      let subscription = await reg.pushManager.getSubscription();
      if (subscription && !keysMatch(subscription.options?.applicationServerKey ?? null, appKeyBytes)) {
        await subscription.unsubscribe().catch(() => {});
        subscription = null;
      }

      if (!subscription) {
        subscription = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: appKeyBytes,
        });
      }

      await api.subscribePush(subscription.toJSON(), token);
      webPushOk = true;
    } catch (err) {
      pushErrorMsg = (err as Error).message || 'Push service unavailable';
    }
  }

  await showBrowserNotification(
    'Krikbuzz Live — Wicket Alerts On',
    'You will receive an instant notification whenever a wicket falls.',
    'krikbuzz-alerts-enabled',
  );

  if (webPushOk) {
    return {
      mode: 'web-push',
      detail: 'Wicket push alerts enabled! A confirmation notification was sent.',
    };
  }

  return {
    mode: 'browser-alerts',
    detail: `Live browser wicket alerts enabled (background push unavailable here: ${pushErrorMsg}). Keep this tab open for instant notifications.`,
  };
}

export async function disableWicketPushNotifications(): Promise<void> {
  try {
    localStorage.removeItem(LOCAL_ALERTS_KEY);
  } catch {
    // ignore
  }
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) return;
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    const existing = reg ? await reg.pushManager.getSubscription() : null;
    if (!existing) return;
    await api.unsubscribePush(existing.endpoint).catch(() => {});
    await existing.unsubscribe();
  } catch {
    // ignore
  }
}

export async function notifyWicketFromLiveBall(ball: BallMessage): Promise<void> {
  if (!ball.isWicket) return;
  const title = `WICKET! ${ball.dismissedBatter || ball.batter} OUT`;
  const body = `${ball.bowler} strikes (${ball.wicketType || 'out'})! Score: ${ball.teamRuns}/${ball.teamWickets} (${ball.overs} ov)`;
  await showBrowserNotification(title, body, `krikbuzz-wicket-${ball.seq}`);
}

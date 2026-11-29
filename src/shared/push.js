import { arrayUnion, doc, setDoc } from 'firebase/firestore';
import { getMessaging, getToken, isSupported, onMessage } from 'firebase/messaging';
import { app, db } from './firebase';

const VAPID_KEY = import.meta.env.VITE_FIREBASE_VAPID_KEY || '';
export const PUSH_CONFIGURED = Boolean(VAPID_KEY);

export async function pushSupported() {
  try { return 'Notification' in window && 'serviceWorker' in navigator && (await isSupported()); } catch { return false; }
}

// Must be called from a click handler (browser permission prompt).
export async function enableBrowserPush(uid, onForeground) {
  if (!PUSH_CONFIGURED) throw new Error('Push is not configured. Set VITE_FIREBASE_VAPID_KEY.');
  if (!(await pushSupported())) throw new Error('This browser does not support push notifications.');
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') throw new Error('Notification permission was not granted.');
  const registration = await navigator.serviceWorker.register('/firebase-messaging-sw.js');
  const messaging = getMessaging(app);
  const token = await getToken(messaging, { vapidKey: VAPID_KEY, serviceWorkerRegistration: registration });
  if (!token) throw new Error('Could not get a push token.');
  await setDoc(doc(db, 'users', uid), { fcm_tokens: arrayUnion(token) }, { merge: true });
  if (onForeground) onMessage(messaging, (payload) => onForeground(payload));
  return token;
}

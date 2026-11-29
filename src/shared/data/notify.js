import { auth } from '../firebase';
import { dbAdd, dbCreateOnce } from './db';

const NOTIFY_URL = (import.meta.env.VITE_NOTIFY_API_URL || '').replace(/\/$/, '');
export const NOTIFY_CONFIGURED = Boolean(NOTIFY_URL);

export const AUDIENCES = [
  { value: 'driver', label: 'Ambulance drivers' },
  { value: 'donor', label: 'Blood donors' },
  { value: 'patient', label: 'Patients' },
  { value: 'hospital', label: 'Hospital staff' },
  { value: 'admin', label: 'System admins' },
];

export const FORWARD_KEY = 'lifeline_forward_alerts';
export const getForwardAlerts = () => { try { return localStorage.getItem(FORWARD_KEY) === '1'; } catch { return false; } };
export const setForwardAlerts = (on) => { try { localStorage.setItem(FORWARD_KEY, on ? '1' : '0'); } catch { /* ignore */ } };

// In-app notification (Firestore). Pass dedupeKey to make the write idempotent.
export function createNotification({ scope = 'hospital', type = 'info', severity = 'moderate', message, ...extra }, dedupeKey) {
  const payload = { scope, type, severity, message, read: false, ...extra };
  return dedupeKey ? dbCreateOnce('notifications', dedupeKey, payload) : dbAdd('notifications', payload);
}

// Off-portal channels (push / SMS / email) go through the backend so that
// Twilio, SMTP and service-account secrets never reach the browser.
export async function sendExternal(body) {
  if (!NOTIFY_URL) {
    throw Object.assign(new Error('Notification service is not configured (VITE_NOTIFY_API_URL).'), { code: 'notify/not-configured' });
  }
  const token = await auth.currentUser?.getIdToken();
  const res = await fetch(`${NOTIFY_URL}/notify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Notification service error (${res.status}).`);
  return data;
}

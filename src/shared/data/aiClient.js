// Connects to the Flask AI API in /backend (rule-based baseline today; swap in trained models later).
// Set VITE_AI_API_URL (e.g. http://localhost:5000). Without it the service is reported unavailable.

import { auth } from '../firebase';

const AI_API_URL = import.meta.env.VITE_AI_API_URL || '';


export async function requestAIPrediction(payload) {
  if (!AI_API_URL) {
    await new Promise((r) => setTimeout(r, 900));
    const err = new Error('AI service is currently unavailable.');
    err.code = 'ai/not-configured';
    throw err;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const token = await auth.currentUser?.getIdToken();
    const res = await fetch(`${AI_API_URL.replace(/\/$/, '')}/predict`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`AI service returned an error (${res.status}).`);
    return await res.json();
  } catch (err) {
    if (err.name === 'AbortError') throw new Error('AI service timed out.');
    const wrapped = new Error('AI service is currently unavailable.');
    wrapped.code = 'ai/unreachable';
    throw wrapped;
  } finally {
    clearTimeout(timeout);
  }
}

import { useSyncExternalStore } from 'react';

const listeners = new Set();
const queries = new Map();
let firestoreReads = 0;
let currentSnapshot = { firestoreReads: 0, queries: [] };

function snapshot() {
  return currentSnapshot;
}

function refreshSnapshot() {
  currentSnapshot = {
    firestoreReads,
    queries: [...queries.values()].map((query) => ({ ...query })),
  };
}

function notify() {
  refreshSnapshot();
  const value = snapshot();
  listeners.forEach((listener) => listener(value));
}

export function recordFirestoreRead() {
  firestoreReads += 1;
  notify();
}

export function reportDataQuery(collection, filter, documents, error = null, details = {}) {
  const key = `${collection}|${filter}`;
  const previous = queries.get(key);
  queries.set(key, {
    key,
    collection,
    filter,
    documents: documents ?? previous?.documents ?? null,
    lastError: error?.message || null,
    active: true,
    ...details,
  });
  notify();
}

export function clearDataQuery(collection, filter) {
  const key = `${collection}|${filter}`;
  const previous = queries.get(key);
  if (!previous) return;
  queries.set(key, { ...previous, active: false });
  notify();
}

export function useDataStatus() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    snapshot,
    snapshot,
  );
}

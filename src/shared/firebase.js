import { initializeApp } from 'firebase/app';
import { getAuth } from 'firebase/auth';
import { getFirestore, initializeFirestore, persistentLocalCache, memoryLocalCache } from 'firebase/firestore';
import { getDatabase } from 'firebase/database';

const firebaseConfig = {
  apiKey: 'AIzaSyDPKkKIS3Uza3WiHFlY7-0W_TlLI458DRE',
  authDomain: 'lifeline-fyp-ad625.firebaseapp.com',
  databaseURL: 'https://lifeline-fyp-ad625-default-rtdb.asia-southeast1.firebasedatabase.app',
  projectId: 'lifeline-fyp-ad625',
  storageBucket: 'lifeline-fyp-ad625.firebasestorage.app',
  messagingSenderId: '231188424645',
  appId: '1:231188424645:web:53fc295e21535c8e08cdac',
};

export const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
let firestore;
try {
  firestore = initializeFirestore(app, {
    localCache: persistentLocalCache(),
    experimentalAutoDetectLongPolling: true,
    ignoreUndefinedProperties: true,
  });
} catch (err) {
  console.warn('[firebase] Persistent Firestore cache unavailable; using memory cache.', err);
  try {
    firestore = initializeFirestore(app, {
      localCache: memoryLocalCache(),
      experimentalAutoDetectLongPolling: true,
      ignoreUndefinedProperties: true,
    });
  } catch {
    firestore = getFirestore(app);
  }
}
export const db = firestore;

export const rtdb = getDatabase(app);
export const firebaseConfigPublic = firebaseConfig;

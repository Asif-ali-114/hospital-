/* Firebase Cloud Messaging service worker — shows push alerts when the portal tab is closed. */
importScripts('https://www.gstatic.com/firebasejs/10.14.1/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/10.14.1/firebase-messaging-compat.js');

firebase.initializeApp({
  apiKey: 'AIzaSyDPKkKIS3Uza3WiHFlY7-0W_TlLI458DRE',
  authDomain: 'lifeline-fyp-ad625.firebaseapp.com',
  projectId: 'lifeline-fyp-ad625',
  storageBucket: 'lifeline-fyp-ad625.firebasestorage.app',
  messagingSenderId: '231188424645',
  appId: '1:231188424645:web:53fc295e21535c8e08cdac',
});

const messaging = firebase.messaging();
messaging.onBackgroundMessage((payload) => {
  const n = payload.notification || {};
  self.registration.showNotification(n.title || 'LIFELINE alert', { body: n.body || '', icon: '/favicon.svg' });
});

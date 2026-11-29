// Google Maps JS API loader. Set VITE_GOOGLE_MAPS_API_KEY in .env to enable maps.
const KEY = import.meta.env.VITE_GOOGLE_MAPS_API_KEY || '';
export const MAPS_CONFIGURED = Boolean(KEY);

let loading = null;

export function loadGoogleMaps() {
  if (!KEY) return Promise.reject(Object.assign(new Error('Google Maps API key is not configured.'), { code: 'maps/no-key' }));
  if (window.google?.maps) return Promise.resolve(window.google.maps);
  if (!loading) {
    loading = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(KEY)}&v=weekly`;
      s.async = true;
      s.onload = () => resolve(window.google.maps);
      s.onerror = () => { loading = null; reject(new Error('Google Maps failed to load.')); };
      document.head.appendChild(s);
    });
  }
  return loading;
}

export const mapsPointLink = (lat, lng) => `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`;
export const mapsDirectionsLink = (from, to) =>
  `https://www.google.com/maps/dir/?api=1&destination=${to.lat},${to.lng}${from ? `&origin=${from.lat},${from.lng}` : ''}`;

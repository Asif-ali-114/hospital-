# LIFELINE — Hospital Portal (complete)

React 19 + Vite + Tailwind 4 + Firebase, plus a small Flask backend (`backend/`).

## Run
```bash
npm install
cp .env.example .env            # fill in what you need (everything is optional)
npm run dev                     # http://localhost:5173

cd backend
python -m venv .venv && source .venv/bin/activate     # Windows: .venv\Scripts\activate
pip install -r requirements.txt
cp .env.example .env            # add serviceAccountKey.json path (+ Twilio / SMTP if wanted)
python app.py                   # http://localhost:5000
```
Deploy security rules: `firebase deploy --only firestore:rules,database`.

## Deployment

For local development and a production build:

```bash
npm install
npm run dev
npm run build
```

`npm run build` uses `vite.config.js` and writes the production site to `dist/`. The `vercel.json` rewrite serves the SPA entry point for routes such as `/dashboard`; Vercel checks for matching static files before applying rewrites, so built assets continue to be served normally. The app uses `BrowserRouter`, which works with this fallback.

In Vercel, use the **Vite** framework preset, build command `npm run build`, and output directory `dist`. Set only the optional `VITE_` variables needed for integrations:

| Variable | Required for portal to load? | Purpose |
|---|---|---|
| `VITE_AI_API_URL` | No | Backend base URL for AI predictions. |
| `VITE_NOTIFY_API_URL` | No | Backend base URL for external notifications. |
| `VITE_GOOGLE_MAPS_API_KEY` | No | Enables interactive Google Maps in map views that use the Google Maps loader. |
| `VITE_OSRM_BASE_URL` | No | Optional OSRM endpoint; when set, it is used for every ambulance route. |
| `VITE_ALLOW_PUBLIC_ROUTING` | No | Set to `true` to use the public OSRM demo server for all patients. Test patients may use it when false. |
| `VITE_FIREBASE_VAPID_KEY` | No | Enables browser push notifications. |
| `VITE_RTDB_LOCATION_PATH` | No | Realtime Database GPS path; defaults to `ambulance_locations`. |

`VITE_` values are included in browser code. Do not put service-account credentials or other server secrets in Vercel client-side environment variables.

## What the portal does now
| Area | Feature |
|---|---|
| Dashboard | Live stats (beds, ICU, **ventilators**, blood), hospital-scoped ambulances, **demand-forecast banner** |
| Bed Management | General, ICU and **ventilator** counts; live-synced; atomic counters (Firestore transactions) |
| Incoming Patients | 10-second accept / reject decision flow; suggested bed type from current hospital capacity; team notification on request |
| Blood Requests (new) | Create requests linked to patients, **alert compatible donors** (in-app + push/SMS), track responses, mark fulfilled (+ add stock) |
| Ambulances | **Google Maps** fleet map, **live GPS from Realtime DB**, route + driving ETA, hospital-scoped list |
| Analytics (new) | Trends, severity, demographics, peak hours, response times, **K-means hotspots**, demand forecast, **CSV export + PDF (print)** |
| Notifications | Inbox + **send alerts** to drivers/donors/patients/staff/admins, history, **auto-alerts** (ICU, beds, ventilators, blood, critical patient, forecast), **FCM push**, **SMS (Twilio)**, **email (SMTP)** |
| AI Prediction | Hospital-load/shortage forecast + patient severity, priority, bed, ICU, ETA from `backend/app.py` |

## Honest notes
- **AI is a rule-based baseline**, clearly labelled as such in the UI and API (`method` field). It is not a trained model.
  Replace `/predict` internals with your trained models; the request/response shape can stay the same.
- **Live ambulance map** interpolates received GPS positions locally in the browser. Incoming ambulance road geometry and remaining ETA use OSRM; requests are cached and limited to at most one per ambulance per minute. A dashed line is explicitly labeled approximate when road geometry is unavailable. **Push / SMS / email** switch on only when their env vars are set; otherwise the UI degrades gracefully
  (maps fall back to "Open in Google Maps" links).
- Public OSRM routing is opt-in with `VITE_ALLOW_PUBLIC_ROUTING=true`; test patients can use the public demo endpoint when the flag is false. This sends ambulance and pickup coordinates to a third party. Keep the default false for real patient data and use a controlled/self-hosted endpoint through `VITE_OSRM_BASE_URL`.
- **Driver App contract** — write GPS to Realtime DB: `/ambulance_locations/<ambulanceId> = { lat, lng, heading?, updated_at? }`.
  Give drivers a custom claim `role: "driver"` (see `database.rules.json`).
- **Donor app contract** — donors append `{ name, donor_id, at }` to `blood_requests/<id>.responses`;
  store `blood_group`, `phone`, `email` and `fcm_tokens` on their `users` doc so `/notify` can reach them.
- **Security** — no profile = no access (the old "default to admin" fallback is gone); hospital staff must have
  `hospital_id`; the "assign first hospital" auto-write is removed. `firestore.rules` scopes **writes** to the
  staff member's own hospital. **Reads** of operational collections are open to hospital staff because the portal
  subscribes to whole collections. To isolate patient data between hospitals, add `where()` filters in
  `src/shared/data/db.js` (needs one consistent hospital field on patient docs) and tighten the read rules.
- Only the **Hospital Portal** exists in this repo. The Admin Portal, User App and Driver App are separate projects.
- Firebase web config in `src/shared/firebase.js` is public by design; protect data with the rules above.

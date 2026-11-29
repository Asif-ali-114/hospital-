"""
LIFELINE backend — Flask service used by the Hospital Portal.

  POST /predict   rule-based AI baseline (severity, priority, bed/ICU need, ETA, hospital load)
  POST /notify    push (FCM) / SMS (Twilio) / email (SMTP) fan-out
  GET  /health

All routes except /health require a Firebase ID token (Authorization: Bearer ...) from a
user whose Firestore profile has role "hospital" or "admin". Secrets stay on the server.
"""
import math
import os
import smtplib
from datetime import datetime, timezone
from email.message import EmailMessage
from functools import wraps

import firebase_admin
from firebase_admin import auth as fb_auth
from firebase_admin import credentials, firestore, messaging
from flask import Flask, g, jsonify, request
from flask_cors import CORS

app = Flask(__name__)
CORS(app, origins=[o.strip() for o in os.getenv("CORS_ORIGINS", "http://localhost:5173").split(",")])

DEV_ALLOW_UNAUTH = os.getenv("DEV_ALLOW_UNAUTH") == "1"   # local testing only
MAX_RECIPIENTS = 300

# --------------------------------------------------------------------------- Firebase
_db = None
try:
    cred_path = os.getenv("FIREBASE_SERVICE_ACCOUNT") or os.getenv("GOOGLE_APPLICATION_CREDENTIALS")
    firebase_admin.initialize_app(credentials.Certificate(cred_path) if cred_path else None)
    _db = firestore.client()
except Exception as exc:  # noqa: BLE001
    print(f"[warn] Firebase Admin not initialised: {exc}")


def staff_required(fn):
    @wraps(fn)
    def wrapper(*args, **kwargs):
        if DEV_ALLOW_UNAUTH:
            g.user = {"uid": "dev", "role": "admin", "hospital_id": None}
            return fn(*args, **kwargs)
        header = request.headers.get("Authorization", "")
        if not header.startswith("Bearer ") or _db is None:
            return jsonify(error="Unauthorized"), 401
        try:
            decoded = fb_auth.verify_id_token(header[7:])
            snap = _db.collection("users").document(decoded["uid"]).get()
            profile = snap.to_dict() or {}
        except Exception:  # noqa: BLE001
            return jsonify(error="Invalid token"), 401
        role = profile.get("role")
        if role not in ("hospital", "admin") or profile.get("status") == "disabled":
            return jsonify(error="Forbidden"), 403
        g.user = {"uid": decoded["uid"], "role": role, "hospital_id": profile.get("hospital_id") or profile.get("hospitalId")}
        return fn(*args, **kwargs)
    return wrapper


@app.get("/health")
def health():
    return jsonify(ok=True, firebase=_db is not None, twilio=bool(os.getenv("TWILIO_ACCOUNT_SID")), smtp=bool(os.getenv("SMTP_HOST")))


# --------------------------------------------------------------------------- AI baseline
CRITICAL_WORDS = ["cardiac", "arrest", "unconscious", "not breathing", "stroke", "severe bleeding", "hemorrhage", "heart attack",
                  "major trauma", "anaphylaxis", "overdose", "gunshot", "stab", "electrocution", "drowning", "severe burn"]
HIGH_WORDS = ["chest pain", "breathing", "seizure", "accident", "fracture", "trauma", "labor", "labour", "burn", "poison",
              "head injury", "bleeding", "pregnan", "diabetic"]
LOW_WORDS = ["fever", "vomit", "cold", "cough", "rash", "minor", "sprain", "headache"]


def _score_patient(p):
    text = f"{p.get('emergencyType', '')} {p.get('symptoms', '')}".lower()
    score = 30
    hits = []
    if any(w in text for w in CRITICAL_WORDS):
        score, hits = 90, [w for w in CRITICAL_WORDS if w in text]
    elif any(w in text for w in HIGH_WORDS):
        score, hits = 68, [w for w in HIGH_WORDS if w in text]
    elif any(w in text for w in LOW_WORDS):
        score, hits = 25, [w for w in LOW_WORDS if w in text]
    age = p.get("age")
    if isinstance(age, (int, float)) and (age < 5 or age > 70):
        score += 10
        hits.append("age risk group")
    floor = {"critical": 85, "high": 65, "moderate": 40, "low": 0}.get(str(p.get("severity", "")).lower(), 0)
    return min(100, max(score, floor)), hits


def _level(score):
    return "critical" if score >= 80 else "high" if score >= 60 else "moderate" if score >= 35 else "low"


def _km(a_lat, a_lng, b_lat, b_lng):
    r = 6371.0
    dlat, dlng = math.radians(b_lat - a_lat), math.radians(b_lng - a_lng)
    h = math.sin(dlat / 2) ** 2 + math.cos(math.radians(a_lat)) * math.cos(math.radians(b_lat)) * math.sin(dlng / 2) ** 2
    return 2 * r * math.asin(math.sqrt(h))


def _risk(ratio):
    return "high" if ratio >= 1 else "medium" if ratio >= 0.6 else "low"


@app.post("/predict")
@staff_required
def predict():
    body = request.get_json(silent=True) or {}
    kind = body.get("predictionType")
    patient = body.get("patient") or {}
    ctx = body.get("context") or {}
    hosp = ctx.get("hospital") or {}
    method = "rule-based baseline (keywords + vitals-free heuristics), not a trained model"
    out = {"type": kind, "method": method, "generated_at": datetime.now(timezone.utc).isoformat()}

    if kind in ("severity", "priority", "bed_requirement", "icu_requirement", "eta") and not patient:
        return jsonify(error="patient is required for this prediction"), 400

    if kind in ("severity", "priority", "bed_requirement", "icu_requirement"):
        score, hits = _score_patient(patient)
        level = _level(score)
        if kind == "severity":
            out.update(label="Severity", score=score, level=level, summary=f"Estimated severity: {level} ({score}/100).",
                       details={"signals": ", ".join(hits) or "none detected", "reported_severity": patient.get("severity")})
        elif kind == "priority":
            p = "P1 – immediate" if score >= 80 else "P2 – urgent" if score >= 60 else "P3 – delayed" if score >= 35 else "P4 – minor"
            out.update(label="Priority", score=score, level=level, summary=f"Triage priority {p}.", details={"signals": ", ".join(hits) or "none detected"})
        elif kind == "bed_requirement":
            avail = hosp.get("availableBeds")
            need = score >= 35
            out.update(label="Bed requirement", score=score, level="high" if need and avail == 0 else level,
                       summary=("General bed likely required." if need else "Likely treat-and-release; bed unlikely.") + (" No beds free right now." if need and avail == 0 else ""),
                       details={"beds_free": avail, "needs_bed": need})
        else:
            avail = hosp.get("availableIcuBeds")
            need = score >= 80
            out.update(label="ICU requirement", score=score, level="high" if need and avail == 0 else level,
                       summary=("ICU admission likely required." if need else "ICU admission not indicated by available data.") + (" No ICU beds free — consider diversion." if need and avail == 0 else ""),
                       details={"icu_beds_free": avail, "needs_icu": need, "ventilators_free": hosp.get("availableVentilators")})
    elif kind == "eta":
        lat, lng, hl, hg = patient.get("lat"), patient.get("lng"), hosp.get("lat"), hosp.get("lng")
        if None not in (lat, lng, hl, hg):
            km = _km(lat, lng, hl, hg) * 1.3  # road-detour factor
            mins = round(km / 35 * 60)
            out.update(label="ETA", level="low", score=mins, summary=f"Estimated arrival in about {mins} min ({km:.1f} km by road).", details={"distance_km": round(km, 1), "assumed_speed_kmh": 35})
        elif patient.get("eta") is not None:
            out.update(label="ETA", level="low", score=patient["eta"], summary=f"Reported ETA is {patient['eta']} min (no GPS to recompute).", details={})
        else:
            return jsonify(error="No GPS coordinates or ETA available for this patient"), 422
    elif kind == "hospital_load":
        tb, ab = hosp.get("totalBeds") or 0, hosp.get("availableBeds") or 0
        ti, ai = hosp.get("icuBeds") or 0, hosp.get("availableIcuBeds") or 0
        occ = round((1 - ab / tb) * 100) if tb else None
        icu_occ = round((1 - ai / ti) * 100) if ti else None
        hourly = [float(x) for x in (ctx.get("hourlyArrivals") or [])][:24]
        recent = sum(hourly[:6]) / 6 if hourly else 0
        base = sum(hourly) / 24 if hourly else 0
        rate = 0.6 * recent + 0.4 * base
        exp6 = rate * 6
        bed_risk = "high" if ab <= 0 else _risk(exp6 * 0.6 / ab)
        icu_risk = "low" if not ti else "high" if ai <= 0 else _risk(exp6 * 0.15 / ai)
        order = {"low": 0, "medium": 1, "high": 2}
        level = max(bed_risk, icu_risk, key=order.get)
        out.update(label="Hospital load", level=level, score=occ,
                   summary=f"Next 6h: ≈{exp6:.1f} arrivals expected. Bed shortage risk {bed_risk}, ICU shortage risk {icu_risk}.",
                   details={"bed_occupancy_pct": occ, "icu_occupancy_pct": icu_occ, "incoming_now": ctx.get("incoming"),
                            "critical_active": ctx.get("criticalActive"), "expected_arrivals_6h": round(exp6, 1),
                            "bed_shortage_risk": bed_risk, "icu_shortage_risk": icu_risk, "ventilators_free": hosp.get("availableVentilators")})
    else:
        return jsonify(error=f"Unknown predictionType '{kind}'"), 400
    return jsonify(out)


# --------------------------------------------------------------------------- Notifications
def _resolve_audience(audience, groups):
    phones, emails, tokens = [], [], []
    if not audience or _db is None:
        return phones, emails, tokens
    for doc in _db.collection("users").where("role", "==", audience).limit(MAX_RECIPIENTS * 2).stream():
        u = doc.to_dict() or {}
        if u.get("status") == "disabled":
            continue
        if groups:
            bg = u.get("blood_group") or u.get("bloodGroup")
            if bg not in groups:
                continue
        if u.get("phone"):
            phones.append(u["phone"])
        if u.get("email"):
            emails.append(u["email"])
        tokens.extend(u.get("fcm_tokens") or [])
    return phones[:MAX_RECIPIENTS], emails[:MAX_RECIPIENTS], tokens[:MAX_RECIPIENTS]


def _send_push(tokens, title, body):
    if not tokens:
        return {"sent": 0, "failed": 0}
    try:
        res = messaging.send_each_for_multicast(messaging.MulticastMessage(tokens=tokens, notification=messaging.Notification(title=title, body=body)))
        return {"sent": res.success_count, "failed": res.failure_count}
    except Exception as exc:  # noqa: BLE001
        return {"sent": 0, "failed": len(tokens), "error": str(exc)}


def _send_sms(phones, body):
    sid, tok, sender = os.getenv("TWILIO_ACCOUNT_SID"), os.getenv("TWILIO_AUTH_TOKEN"), os.getenv("TWILIO_FROM")
    if not (sid and tok and sender):
        return {"sent": 0, "failed": len(phones), "error": "Twilio not configured"}
    from twilio.rest import Client  # imported lazily so the service runs without twilio installed
    client, sent, failed = Client(sid, tok), 0, 0
    for number in phones:
        try:
            client.messages.create(to=number, from_=sender, body=body[:300])
            sent += 1
        except Exception:  # noqa: BLE001
            failed += 1
    return {"sent": sent, "failed": failed}


def _send_email(addresses, subject, body):
    host = os.getenv("SMTP_HOST")
    if not host:
        return {"sent": 0, "failed": len(addresses), "error": "SMTP not configured"}
    sent, failed = 0, 0
    try:
        with smtplib.SMTP(host, int(os.getenv("SMTP_PORT", "587")), timeout=15) as smtp:
            smtp.starttls()
            if os.getenv("SMTP_USER"):
                smtp.login(os.getenv("SMTP_USER"), os.getenv("SMTP_PASSWORD", ""))
            for addr in addresses:
                msg = EmailMessage()
                msg["From"], msg["To"], msg["Subject"] = os.getenv("SMTP_FROM", os.getenv("SMTP_USER", "alerts@lifeline.local")), addr, subject
                msg.set_content(body)
                try:
                    smtp.send_message(msg)
                    sent += 1
                except Exception:  # noqa: BLE001
                    failed += 1
    except Exception as exc:  # noqa: BLE001
        return {"sent": sent, "failed": len(addresses) - sent, "error": str(exc)}
    return {"sent": sent, "failed": failed}


@app.post("/notify")
@staff_required
def notify():
    b = request.get_json(silent=True) or {}
    message = (b.get("message") or "").strip()
    channels = [c for c in (b.get("channels") or []) if c in ("push", "sms", "email")]
    if not message or len(message) > 400:
        return jsonify(error="message is required (max 400 chars)"), 400
    if not channels:
        return jsonify(error="no valid channels"), 400
    if g.user["role"] == "hospital" and b.get("hospitalId") not in (None, g.user["hospital_id"]):
        return jsonify(error="hospitalId does not match your account"), 403

    groups = b.get("groups") or ([b["group"]] if b.get("group") else None)
    phones, emails, tokens = _resolve_audience(b.get("audience"), groups)
    direct = b.get("recipients") or {}
    phones += [p for p in (direct.get("phones") or [])[:5] if isinstance(p, str)]
    emails += [e for e in (direct.get("emails") or [])[:5] if isinstance(e, str)]

    subject = (b.get("subject") or "LIFELINE alert")[:120]
    results = {}
    if "push" in channels:
        results["push"] = _send_push(tokens, subject, message)
    if "sms" in channels:
        results["sms"] = _send_sms(phones, message)
    if "email" in channels:
        results["email"] = _send_email(emails, subject, message)
    return jsonify(ok=True, results=results)


if __name__ == "__main__":
    app.run(host="0.0.0.0", port=int(os.getenv("PORT", "5000")), debug=os.getenv("FLASK_DEBUG") == "1")

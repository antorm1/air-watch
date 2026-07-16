"""AirWatch FastAPI application."""
import os
from datetime import datetime, timezone

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse, JSONResponse

from . import db
from .models import (
    StationOut, NearestStationOut, Reading, ReadingCreate,
    CitizenReport, CitizenReportCreate, AlertOut, HealthAdviceOut, StatsOut,
)

app = FastAPI(
    title="AirWatch API",
    description="Local air-quality & wildfire-smoke alert API by Antorm.",
    version="1.0.0",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


# ---------------------------------------------------------------------------
# Startup
# ---------------------------------------------------------------------------
@app.on_event("startup")
def init_db() -> None:
    db.init_db()


# ---------------------------------------------------------------------------
# Health
# ---------------------------------------------------------------------------
@app.get("/health")
def health() -> dict:
    return {"status": "ok", "service": "airwatch", "time": datetime.now(timezone.utc).isoformat()}


# ---------------------------------------------------------------------------
# Stations
# ---------------------------------------------------------------------------
def _latest_for_station(cur, station_id: int) -> dict:
    row = cur.execute(
        """SELECT aqi, wildfire_smoke, recorded_at, dominant_pollutant
           FROM readings WHERE station_id = ? ORDER BY recorded_at DESC LIMIT 1""",
        (station_id,),
    ).fetchone()
    if not row:
        return {"latest_aqi": None, "category": None, "wildfire_smoke": False, "last_updated": None}
    cat = db.aqi_category(row["aqi"])
    return {
        "latest_aqi": row["aqi"],
        "category": cat["category"],
        "wildfire_smoke": bool(row["wildfire_smoke"]),
        "last_updated": row["recorded_at"],
        "dominant_pollutant": row["dominant_pollutant"],
    }


@app.get("/stations", response_model=list[StationOut])
def get_stations() -> list[dict]:
    conn = db.get_conn()
    try:
        rows = conn.execute("SELECT id, name, lat, lng FROM stations ORDER BY name").fetchall()
        out = []
        for r in rows:
            latest = _latest_for_station(conn, r["id"])
            out.append({
                "id": r["id"], "name": r["name"], "lat": r["lat"], "lng": r["lng"],
                **latest,
            })
        return out
    finally:
        conn.close()


@app.get("/readings", response_model=list[Reading])
def get_readings(station_id: int = Query(..., description="Station id")) -> list[dict]:
    conn = db.get_conn()
    try:
        rows = conn.execute(
            "SELECT * FROM readings WHERE station_id = ? ORDER BY recorded_at DESC LIMIT 200",
            (station_id,),
        ).fetchall()
        return [_reading_with_meta(r) for r in rows]
    finally:
        conn.close()


@app.get("/nearest", response_model=list[NearestStationOut])
def get_nearest(
    lat: float = Query(..., description="User latitude"),
    lng: float = Query(..., description="User longitude"),
    radius_km: float = Query(50.0, description="Search radius in km"),
) -> list[dict]:
    conn = db.get_conn()
    try:
        rows = conn.execute("SELECT id, name, lat, lng FROM stations").fetchall()
        out = []
        for r in rows:
            dist = db.haversine(lat, lng, r["lat"], r["lng"])
            if dist <= radius_km:
                latest = _latest_for_station(conn, r["id"])
                out.append({
                    "id": r["id"], "name": r["name"], "lat": r["lat"], "lng": r["lng"],
                    "distance_km": round(dist, 2), **latest,
                })
        out.sort(key=lambda s: s["distance_km"])
        return out
    finally:
        conn.close()


# ---------------------------------------------------------------------------
# Alerts
# ---------------------------------------------------------------------------
@app.get("/alerts", response_model=list[AlertOut])
def get_alerts() -> list[dict]:
    conn = db.get_conn()
    try:
        rows = conn.execute("SELECT id, name FROM stations ORDER BY name").fetchall()
        alerts = []
        for r in rows:
            latest = _latest_for_station(conn, r["id"])
            aqi = latest["latest_aqi"]
            if aqi is None and not latest["wildfire_smoke"]:
                continue
            aqi = aqi if aqi is not None else 0
            cat = db.aqi_category(aqi)
            is_smoke = latest["wildfire_smoke"]
            if aqi >= 150 or is_smoke:
                reasons = []
                if is_smoke:
                    reasons.append("wildfire smoke detected")
                if aqi >= 150:
                    reasons.append(f"AQI {aqi} ({cat['category']})")
                alerts.append({
                    "station_id": r["id"],
                    "name": r["name"],
                    "aqi": aqi,
                    "category": cat["category"],
                    "color": cat["color"],
                    "advice": cat["advice"],
                    "wildfire_smoke": is_smoke,
                    "reason": "; ".join(reasons),
                })
        # Most severe first
        alerts.sort(key=lambda a: a["aqi"], reverse=True)
        return alerts
    finally:
        conn.close()


# ---------------------------------------------------------------------------
# Health advice
# ---------------------------------------------------------------------------
_GROUP_BASE: dict[str, str] = {
    "children": "Children's lungs are still developing and they breathe more air per body weight.",
    "elderly": "Older adults are more likely to have heart or lung conditions aggravated by pollution.",
    "asthma": "Respiratory conditions (asthma, COPD) make airways sensitive to fine particles and ozone.",
    "outdoor_workers": "Outdoor workers have prolonged exposure during physical exertion.",
    "general": "General public guidance for current air quality.",
}

_RISK_LEVEL = {
    "Good": 0,
    "Moderate": 1,
    "Unhealthy for Sensitive Groups": 2,
    "Unhealthy": 3,
    "Very Unhealthy": 4,
    "Hazardous": 5,
}


def _group_advice(group: str, aqi: int) -> HealthAdviceOut:
    cat = db.aqi_category(aqi)
    cat_name = cat["category"]
    level = _RISK_LEVEL.get(cat_name, 0)
    base = _GROUP_BASE.get(group, _GROUP_BASE["general"])

    if level <= 1:
        detail = {
            "children": "Safe to play and learn outdoors. Keep usual routines.",
            "elderly": "Normal activity is fine. Stay hydrated.",
            "asthma": "No special precautions needed; keep reliever medication handy as usual.",
            "outdoor_workers": "Normal outdoor work is fine. Take regular breaks and water.",
            "general": "Enjoy outdoor activities as normal.",
        }[group]
    elif level == 2:
        detail = {
            "children": "Limit prolonged vigorous outdoor play; move sports indoors if possible.",
            "elderly": "Reduce strenuous outdoor errands; rest if you feel short of breath.",
            "asthma": "Keep your inhaler nearby and avoid triggering activities outdoors.",
            "outdoor_workers": "Take frequent breaks, monitor symptoms, and reduce heavy exertion.",
            "general": "Sensitive individuals should ease up on outdoor exertion.",
        }[group]
    elif level == 3:
        detail = {
            "children": "Keep children indoors; cancel outdoor sports and recess activities.",
            "elderly": "Stay indoors with windows closed; avoid outdoor exertion entirely.",
            "asthma": "Remain indoors, pre-medicate per your action plan, and seek care if symptoms rise.",
            "outdoor_workers": "Shift to indoor tasks; if outdoor work is unavoidable wear an N95 and rotate shifts.",
            "general": "Everyone should limit time outdoors and avoid heavy exertion.",
        }[group]
    elif level == 4:
        detail = {
            "children": "Do not go outside. Use filtered/indoor air and watch for coughing or wheezing.",
            "elderly": "Stay indoors; check on neighbours and seek medical help for chest or breathing issues.",
            "asthma": "Stay indoors with medication; contact your clinician if you need rescue treatment.",
            "outdoor_workers": "Suspend outdoor work; if essential, full respiratory protection is required.",
            "general": "Avoid outdoor activity; remain in filtered indoor air.",
        }[group]
    else:
        detail = {
            "children": "Emergency: keep children sealed indoors with clean air; evacuate area if advised.",
            "elderly": "Emergency: remain indoors, run filtration, and get urgent care for any breathing difficulty.",
            "asthma": "Emergency: stay in clean indoor air, follow rescue plan, and seek emergency care if needed.",
            "outdoor_workers": "Emergency: all outdoor work must stop; use supplied-air respirators only if absolutely required.",
            "general": "Emergency conditions: stay indoors, seal windows, and avoid all outdoor exertion.",
        }[group]

    advice = f"{base} {detail}"
    return HealthAdviceOut(
        group=group, aqi=aqi, category=cat_name, color=cat["color"], advice=advice
    )


@app.get("/health-advice", response_model=HealthAdviceOut)
def health_advice(
    group: str = Query("general", description="children|elderly|asthma|outdoor_workers|general"),
    aqi: int = Query(..., ge=0, le=500),
) -> HealthAdviceOut:
    allowed = {"children", "elderly", "asthma", "outdoor_workers", "general"}
    if group not in allowed:
        raise HTTPException(status_code=400, detail=f"group must be one of {sorted(allowed)}")
    return _group_advice(group, aqi)


# ---------------------------------------------------------------------------
# Ingest readings (citizen / device)
# ---------------------------------------------------------------------------
def _resolve_station(cur, station_id, name, lat, lng):
    if station_id is not None:
        row = cur.execute("SELECT id FROM stations WHERE id = ?", (station_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="station_id not found")
        return station_id
    if name and lat is not None and lng is not None:
        cur = cur.execute(
            "INSERT INTO stations (name, lat, lng) VALUES (?, ?, ?)",
            (name, lat, lng),
        )
        return cur.lastrowid
    raise HTTPException(
        status_code=400,
        detail="Provide station_id, or (name, lat, lng) to create a station.",
    )


@app.post("/readings", response_model=Reading, status_code=201)
def create_reading(payload: ReadingCreate) -> dict:
    conn = db.get_conn()
    try:
        station_id = _resolve_station(conn, payload.station_id, payload.name, payload.lat, payload.lng)
        ts = datetime.now(timezone.utc).isoformat()
        cur = conn.execute(
            """INSERT INTO readings
               (station_id, aqi, pm25, pm10, o3, wildfire_smoke, recorded_at, dominant_pollutant)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
            (
                station_id, payload.aqi, payload.pm25, payload.pm10, payload.o3,
                int(payload.wildfire_smoke), ts, _dominant(payload),
            ),
        )
        rid = cur.lastrowid
        conn.commit()
        row = conn.execute("SELECT * FROM readings WHERE id = ?", (rid,)).fetchone()
        return _reading_with_meta(row)
    finally:
        conn.close()


def _dominant(p: ReadingCreate) -> str:
    vals = {"pm25": p.pm25, "pm10": p.pm10, "o3": p.o3}
    present = {k: v for k, v in vals.items() if v is not None}
    if not present:
        return None
    return max(present, key=present.get)


def _reading_with_meta(row) -> dict:
    cat = db.aqi_category(row["aqi"])
    return {
        "id": row["id"],
        "station_id": row["station_id"],
        "aqi": row["aqi"],
        "pm25": row["pm25"],
        "pm10": row["pm10"],
        "o3": row["o3"],
        "wildfire_smoke": bool(row["wildfire_smoke"]),
        "recorded_at": row["recorded_at"],
        "dominant_pollutant": row["dominant_pollutant"],
        "category": cat["category"],
        "color": cat["color"],
        "advice": cat["advice"],
    }


# ---------------------------------------------------------------------------
# Citizen reports
# ---------------------------------------------------------------------------
@app.post("/reports", response_model=CitizenReport, status_code=201)
def create_report(payload: CitizenReportCreate) -> dict:
    conn = db.get_conn()
    try:
        ts = datetime.now(timezone.utc).isoformat()
        cur = conn.execute(
            """INSERT INTO reports (location_name, lat, lng, observed_aqi, visibility, notes, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?)""",
            (payload.location_name, payload.lat, payload.lng, payload.observed_aqi,
             payload.visibility, payload.notes, ts),
        )
        rid = cur.lastrowid
        conn.commit()
        row = conn.execute("SELECT * FROM reports WHERE id = ?", (rid,)).fetchone()
        return dict(row)
    finally:
        conn.close()


@app.get("/reports", response_model=list[CitizenReport])
def get_reports(limit: int = Query(50, ge=1, le=500)) -> list[dict]:
    conn = db.get_conn()
    try:
        rows = conn.execute(
            "SELECT * FROM reports ORDER BY created_at DESC LIMIT ?", (limit,)
        ).fetchall()
        return [dict(r) for r in rows]
    finally:
        conn.close()


# ---------------------------------------------------------------------------
# Stats
# ---------------------------------------------------------------------------
@app.get("/stats", response_model=StatsOut)
def get_stats() -> dict:
    conn = db.get_conn()
    try:
        stations = conn.execute("SELECT COUNT(*) AS c FROM stations").fetchone()["c"]
        rows = conn.execute(
            """SELECT r.aqi, r.wildfire_smoke, r.recorded_at, r.station_id
               FROM readings r
               INNER JOIN (
                 SELECT station_id, MAX(recorded_at) AS mx
                 FROM readings GROUP BY station_id
               ) m ON r.station_id = m.station_id AND r.recorded_at = m.mx"""
        ).fetchall()
        if not rows:
            return {"stations": stations, "avg_aqi": 0, "smoke_alerts": 0}
        aqis = [r["aqi"] for r in rows]
        smoke = sum(1 for r in rows if r["wildfire_smoke"])
        return {
            "stations": stations,
            "avg_aqi": round(sum(aqis) / len(aqis)),
            "smoke_alerts": smoke,
        }
    finally:
        conn.close()


# ---------------------------------------------------------------------------
# Static frontend (served in the Docker image)
# ---------------------------------------------------------------------------
_FRONTEND_DIST = os.environ.get("FRONTEND_DIST", "/app/frontend/dist")


@app.get("/api-docs-redirect")
def _docs() -> dict:
    return {"message": "API docs at /docs"}


if os.path.isdir(_FRONTEND_DIST):
    app.mount("/assets", StaticFiles(directory=os.path.join(_FRONTEND_DIST, "assets")), name="assets")

    @app.get("/")
    def index() -> FileResponse:
        return FileResponse(os.path.join(_FRONTEND_DIST, "index.html"))

    @app.get("/{full_path:path}")
    def spa_fallback(full_path: str):
        # Serve index.html for client-side routes, but keep API paths json
        if full_path.startswith("docs") or full_path.startswith("openapi") or full_path.startswith("redoc"):
            return JSONResponse({"detail": "not found"}, status_code=404)
        index_file = os.path.join(_FRONTEND_DIST, "index.html")
        if os.path.exists(index_file):
            return FileResponse(index_file)
        return JSONResponse({"detail": "frontend not built"}, status_code=404)


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="0.0.0.0", port=int(os.environ.get("PORT", "8000")))

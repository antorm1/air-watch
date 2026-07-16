"""SQLite persistence layer for AirWatch (stdlib only, no ORM)."""
import math
import os
import sqlite3
from datetime import datetime, timedelta, timezone

DB_PATH = os.environ.get("DB_PATH", "./airwatch.db")

SCHEMA = """
CREATE TABLE IF NOT EXISTS stations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    lat REAL NOT NULL,
    lng REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS readings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    station_id INTEGER NOT NULL,
    aqi INTEGER NOT NULL,
    pm25 REAL,
    pm10 REAL,
    o3 REAL,
    wildfire_smoke INTEGER NOT NULL DEFAULT 0,
    recorded_at TEXT NOT NULL,
    dominant_pollutant TEXT,
    FOREIGN KEY (station_id) REFERENCES stations(id)
);

CREATE TABLE IF NOT EXISTS reports (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    location_name TEXT NOT NULL,
    lat REAL NOT NULL,
    lng REAL NOT NULL,
    observed_aqi INTEGER,
    visibility TEXT NOT NULL,
    notes TEXT,
    created_at TEXT NOT NULL
);
"""


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def get_conn() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def init_db() -> None:
    conn = get_conn()
    try:
        conn.executescript(SCHEMA)
        conn.commit()
        _seed_if_empty(conn)
    finally:
        conn.close()


# ---------------------------------------------------------------------------
# AQI categorization
# ---------------------------------------------------------------------------
def aqi_category(aqi: int) -> dict:
    """Return {category, color, advice} for a US-EPA AQI value."""
    aqi = int(aqi)
    if aqi <= 50:
        return {
            "category": "Good",
            "color": "#16a34a",
            "advice": "Air quality is satisfactory and air pollution poses little or no risk.",
        }
    if aqi <= 100:
        return {
            "category": "Moderate",
            "color": "#ca8a04",
            "advice": "Air quality is acceptable; unusually sensitive people should consider limiting prolonged outdoor exertion.",
        }
    if aqi <= 150:
        return {
            "category": "Unhealthy for Sensitive Groups",
            "color": "#ea580c",
            "advice": "Sensitive groups (children, elderly, respiratory conditions) should reduce prolonged or heavy outdoor exertion.",
        }
    if aqi <= 200:
        return {
            "category": "Unhealthy",
            "color": "#dc2626",
            "advice": "Everyone may begin to experience health effects; limit time spent outdoors and avoid strenuous activity.",
        }
    if aqi <= 300:
        return {
            "category": "Very Unhealthy",
            "color": "#7c3aed",
            "advice": "Health alert: risk of effects is increased for everyone. Avoid outdoor activity and keep windows closed.",
        }
    return {
        "category": "Hazardous",
        "color": "#7f1d1d",
        "advice": "Emergency conditions: everyone should avoid all outdoor exertion. Stay indoors with filtration if possible.",
    }


def haversine(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    """Great-circle distance in kilometres between two lat/lng points."""
    r = 6371.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dphi = math.radians(lat2 - lat1)
    dlam = math.radians(lng2 - lng1)
    a = (
        math.sin(dphi / 2) ** 2
        + math.cos(p1) * math.cos(p2) * math.sin(dlam / 2) ** 2
    )
    return 2 * r * math.asin(math.sqrt(a))


# ---------------------------------------------------------------------------
# Seed data
# ---------------------------------------------------------------------------
def _seed_if_empty(conn: sqlite3.Connection) -> None:
    cur = conn.execute("SELECT COUNT(*) AS c FROM stations")
    if cur.fetchone()["c"] > 0:
        return

    now = datetime.now(timezone.utc)
    stations = [
        ("Nairobi CBD", -1.2864, 36.8172),
        ("Kibera", -1.3127, 36.7920),
        ("Karen", -1.3190, 36.7110),
        ("Mombasa Likoni", -4.0763, 39.6660),
        ("Eldoret", 0.5143, 35.2698),
        ("Nakuru Menengai", -0.3031, 36.0800),  # wildfire smoke seed
    ]
    station_ids = []
    for name, lat, lng in stations:
        cur = conn.execute(
            "INSERT INTO stations (name, lat, lng) VALUES (?, ?, ?)",
            (name, lat, lng),
        )
        station_ids.append(cur.lastrowid)

    # Helper to make a reading row
    def add(station_id, aqi, pm25, pm10, o3, smoke, minutes_ago):
        ts = (now - timedelta(minutes=minutes_ago)).isoformat()
        vals = {"pm25": pm25, "pm10": pm10, "o3": o3}
        dom = max((k for k, v in vals.items() if v is not None), key=lambda k: vals[k])
        conn.execute(
            """INSERT INTO readings
               (station_id, aqi, pm25, pm10, o3, wildfire_smoke, recorded_at, dominant_pollutant)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
            (station_id, aqi, pm25, pm10, o3, int(smoke), ts, dom),
        )

    # Nairobi CBD — moderate
    add(station_ids[0], 88, 28.0, 55.0, 40.0, False, 25)
    add(station_ids[0], 95, 31.0, 60.0, 44.0, False, 220)
    # Kibera — unhealthy for sensitive (smog)
    add(station_ids[1], 142, 52.0, 88.0, 35.0, False, 40)
    add(station_ids[1], 130, 48.0, 80.0, 33.0, False, 300)
    # Karen — good
    add(station_ids[2], 42, 12.0, 24.0, 30.0, False, 30)
    # Mombasa — moderate
    add(station_ids[3], 110, 38.0, 70.0, 60.0, False, 55)
    # Eldoret — good
    add(station_ids[4], 36, 10.0, 20.0, 28.0, False, 70)
    # Nakuru Menengai — hazardous wildfire smoke
    add(station_ids[5], 268, 215.0, 180.0, 25.0, True, 15)
    add(station_ids[5], 240, 190.0, 160.0, 22.0, True, 180)

    conn.commit()

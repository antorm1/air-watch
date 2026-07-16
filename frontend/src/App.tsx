import React, { useState, useEffect, useCallback } from 'react';
import {
  Wind, MapPin, AlertTriangle, Flame, ShieldCheck, Baby, HeartPulse,
  Briefcase, Users, Droplets, Radio, Send, Loader2, CloudOff,
  Activity, Thermometer, RefreshCw, Crosshair, ChevronDown, Cigarette
} from 'lucide-react';

const API = (import.meta.env.VITE_API as string) || 'http://localhost:8000';

/* ---------- Types ---------- */
interface Station {
  id: number;
  name: string;
  lat: number;
  lng: number;
  latest_aqi: number | null;
  category: string | null;
  wildfire_smoke: boolean;
  last_updated: string | null;
}

interface NearestStation extends Station {
  distance_km: number;
}

interface Alert {
  station_id: number;
  name: string;
  aqi: number;
  category: string;
  color: string;
  advice: string;
  wildfire_smoke: boolean;
  reason: string;
}

interface Stats {
  stations: number;
  avg_aqi: number;
  smoke_alerts: number;
}

interface Reading {
  id: number;
  station_id: number;
  aqi: number;
  pm25: number | null;
  pm10: number | null;
  o3: number | null;
  wildfire_smoke: boolean;
  recorded_at: string;
  dominant_pollutant: string | null;
  category: string | null;
  color: string | null;
  advice: string | null;
}

interface HealthAdvice {
  group: string;
  aqi: number;
  category: string;
  color: string;
  advice: string;
}

type GroupKey = 'children' | 'elderly' | 'asthma' | 'outdoor_workers' | 'general';

const GROUPS: { key: GroupKey; label: string; icon: React.ReactNode }[] = [
  { key: 'children', label: 'Children', icon: <Baby className="w-4 h-4" /> },
  { key: 'elderly', label: 'Elderly', icon: <Users className="w-4 h-4" /> },
  { key: 'asthma', label: 'Asthma / Respiratory', icon: <HeartPulse className="w-4 h-4" /> },
  { key: 'outdoor_workers', label: 'Outdoor Workers', icon: <Briefcase className="w-4 h-4" /> },
  { key: 'general', label: 'General Public', icon: <Users className="w-4 h-4" /> },
];

/* ---------- AQI visual scale (frontend mirror of backend) ---------- */
function aqiInfo(aqi: number | null): {
  category: string; color: string; text: string; bg: string; ring: string; advice: string;
} {
  if (aqi == null) {
    return {
      category: 'No Data', color: '#6b7280', text: 'text-gray-700',
      bg: 'bg-gray-100', ring: 'ring-gray-300', advice: 'No recent reading available for this location.',
    };
  }
  if (aqi <= 50) return { category: 'Good', color: '#16a34a', text: 'text-green-700', bg: 'bg-green-100', ring: 'ring-green-300', advice: 'Air quality is satisfactory. It is a great time to be active outside.' };
  if (aqi <= 100) return { category: 'Moderate', color: '#ca8a04', text: 'text-yellow-700', bg: 'bg-yellow-100', ring: 'ring-yellow-300', advice: 'Acceptable air quality. Unusually sensitive people should consider limiting prolonged exertion.' };
  if (aqi <= 150) return { category: 'Unhealthy for Sensitive Groups', color: '#ea580c', text: 'text-orange-700', bg: 'bg-orange-100', ring: 'ring-orange-300', advice: 'Sensitive groups should reduce prolonged or heavy outdoor exertion.' };
  if (aqi <= 200) return { category: 'Unhealthy', color: '#dc2626', text: 'text-red-700', bg: 'bg-red-100', ring: 'ring-red-300', advice: 'Everyone may begin to experience health effects. Limit time outdoors.' };
  if (aqi <= 300) return { category: 'Very Unhealthy', color: '#7c3aed', text: 'text-purple-700', bg: 'bg-purple-100', ring: 'ring-purple-300', advice: 'Health alert: the risk of effects is increased for everyone. Avoid outdoor activity.' };
  return { category: 'Hazardous', color: '#7f1d1d', text: 'text-red-900', bg: 'bg-red-900', ring: 'ring-red-800', advice: 'Emergency conditions: everyone should avoid all outdoor exertion. Stay indoors.' };
}

function hexToStyle(hex: string) {
  return { backgroundColor: hex };
}

function fmtTime(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function dominantLabel(p: string | null): string {
  if (p === 'pm25') return 'PM2.5';
  if (p === 'pm10') return 'PM10';
  if (p === 'o3') return 'O₃ (Ozone)';
  if (p == null) return '—';
  return p.toUpperCase();
}

/* ---------- Component ---------- */
const POLLUTANTS: { key: 'pm25' | 'pm10' | 'o3'; label: string; icon: React.ReactNode }[] = [
  { key: 'pm25', label: 'PM2.5', icon: <Cigarette className="w-4 h-4" /> },
  { key: 'pm10', label: 'PM10', icon: <Droplets className="w-4 h-4" /> },
  { key: 'o3', label: 'O₃', icon: <Activity className="w-4 h-4" /> },
];

export default function AirWatch() {
  const [stations, setStations] = useState<Station[]>([]);
  const [nearest, setNearest] = useState<NearestStation[]>([]);
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [stats, setStats] = useState<Stats | null>(null);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [readings, setReadings] = useState<Reading[]>([]);
  const [advice, setAdvice] = useState<Record<GroupKey, HealthAdvice>>({} as any);
  const [userLoc, setUserLoc] = useState<{ lat: number; lng: number } | null>(null);
  const [locStatus, setLocStatus] = useState<'idle' | 'locating' | 'denied' | 'ok'>('idle');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [lastRefresh, setLastRefresh] = useState<number>(Date.now());

  const [reportOpen, setReportOpen] = useState(false);
  const [report, setReport] = useState({
    location_name: '',
    observed_aqi: '',
    visibility: 'hazy' as 'hazy' | 'clear' | 'severe',
    notes: '',
  });
  const [reportMsg, setReportMsg] = useState<string | null>(null);
  const [reportBusy, setReportBusy] = useState(false);

  const selected: Station | undefined = React.useMemo(
    () => stations.find(s => s.id === selectedId) ?? nearest.find(s => s.id === selectedId),
    [stations, nearest, selectedId]
  );
  const selectedInfo = aqiInfo(selected?.latest_aqi ?? null);
  const latestReading: Reading | undefined = readings[0];

  const fetchAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [st, al, stStats] = await Promise.all([
        fetch(`${API}/stations`).then(r => r.json()),
        fetch(`${API}/alerts`).then(r => r.json()),
        fetch(`${API}/stats`).then(r => r.json()),
      ]);
      setStations(st);
      setAlerts(al);
      setStats(stStats);
      if (selectedId == null && (st as Station[]).length) {
        const pick = userLoc ? null : st[0];
        setSelectedId(pick ? pick.id : st[0].id);
      }
    } catch (e: any) {
      setError('Could not reach the AirWatch backend. Is it running on ' + API + '?');
    } finally {
      setLoading(false);
      setLastRefresh(Date.now());
    }
  }, [userLoc, selectedId]);

  const fetchNearest = useCallback(async (lat: number, lng: number) => {
    try {
      const data = await fetch(`${API}/nearest?lat=${lat}&lng=${lng}&radius_km=500`).then(r => r.json());
      setNearest(data);
      if (selectedId == null && data.length) setSelectedId(data[0].id);
    } catch { /* ignore nearest failure */ }
  }, [selectedId]);

  const fetchReadings = useCallback(async (id: number) => {
    try {
      const data = await fetch(`${API}/readings?station_id=${id}`).then(r => r.json());
      setReadings(data);
    } catch { setReadings([]); }
  }, []);

  const fetchAdvice = useCallback(async (aqi: number | null) => {
    if (aqi == null) { setAdvice({} as any); return; }
    try {
      const results = await Promise.all(
        GROUPS.map(g => fetch(`${API}/health-advice?group=${g.key}&aqi=${aqi}`).then(r => r.json()))
      );
      const map: any = {};
      results.forEach((r, i) => { map[GROUPS[i].key] = r; });
      setAdvice(map);
    } catch { /* keep prior */ }
  }, []);

  useEffect(() => { fetchAll(); }, [fetchAll, lastRefresh]);
  useEffect(() => { if (selectedId != null) fetchReadings(selectedId); }, [selectedId, fetchReadings]);
  useEffect(() => { fetchAdvice(selected?.latest_aqi ?? null); }, [selected?.latest_aqi, fetchAdvice]);

  const requestLocation = () => {
    if (!('geolocation' in navigator)) { setLocStatus('denied'); return; }
    setLocStatus('locating');
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const loc = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        setUserLoc(loc);
        setLocStatus('ok');
        fetchNearest(loc.lat, loc.lng);
      },
      () => setLocStatus('denied'),
      { enableHighAccuracy: false, timeout: 8000 }
    );
  };

  useEffect(() => { requestLocation(); /* try silently on load */ /* eslint-disable-next-line */ }, []);

  const submitReport = async () => {
    setReportBusy(true);
    setReportMsg(null);
    try {
      const body: any = {
        location_name: report.location_name.trim() || (selected?.name ?? 'Unknown location'),
        lat: userLoc?.lat ?? selected?.lat ?? 0,
        lng: userLoc?.lng ?? selected?.lng ?? 0,
        visibility: report.visibility,
        notes: report.notes.trim(),
      };
      const aqiNum = parseInt(report.observed_aqi, 10);
      if (!isNaN(aqiNum)) body.observed_aqi = aqiNum;
      const res = await fetch(`${API}/reports`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error('failed');
      setReportMsg('✓ Report submitted. Thank you for helping your community!');
      setReport({ location_name: '', observed_aqi: '', visibility: 'hazy', notes: '' });
      setTimeout(() => setReportOpen(false), 1500);
    } catch {
      setReportMsg('✗ Could not submit report. Check your connection and try again.');
    } finally {
      setReportBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-800">
      {/* Header */}
      <header className="bg-gradient-to-r from-sky-700 via-sky-600 to-cyan-600 text-white shadow-lg sticky top-0 z-30">
        <div className="max-w-3xl mx-auto px-4 py-3 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <div className="bg-white/20 p-1.5 rounded-lg"><Wind className="w-6 h-6" /></div>
            <div className="leading-tight">
              <h1 className="text-lg font-bold tracking-tight">Antorm • AirWatch</h1>
              <p className="text-[11px] text-sky-100">Local air quality & wildfire-smoke alerts</p>
            </div>
          </div>
          <button
            onClick={() => setLastRefresh(Date.now())}
            className="flex items-center gap-1 text-xs bg-white/15 hover:bg-white/25 px-2.5 py-1.5 rounded-lg transition"
            title="Refresh"
          >
            <RefreshCw className="w-4 h-4" /> Refresh
          </button>
        </div>
      </header>

      <main className="max-w-3xl mx-auto px-4 py-4 space-y-4">

        {/* Error */}
        {error && (
          <div className="bg-red-50 border border-red-200 text-red-700 rounded-xl p-4 flex items-start gap-2">
            <CloudOff className="w-5 h-5 mt-0.5 shrink-0" />
            <div className="text-sm">{error}</div>
          </div>
        )}

        {loading && stations.length === 0 && (
          <div className="flex items-center justify-center py-16 text-slate-500">
            <Loader2 className="w-6 h-6 animate-spin mr-2" /> Loading AirWatch…
          </div>
        )}

        {/* Wildfire smoke banner */}
        {selected?.wildfire_smoke && (
          <div className="rounded-xl bg-red-600 text-white p-4 shadow-md">
            <div className="flex items-start gap-3">
              <Flame className="w-6 h-6 shrink-0 mt-0.5" />
              <div>
                <h3 className="font-bold text-base flex items-center gap-2">
                  <AlertTriangle className="w-5 h-5" /> Wildfire Smoke Alert — {selected.name}
                </h3>
                <ul className="text-sm text-red-50 mt-1 list-disc list-inside space-y-0.5">
                  <li>Close windows and doors; run an air purifier if available.</li>
                  <li>Wear an N95/KN95 mask outdoors; avoid all outdoor exertion.</li>
                  <li>Keep children, elderly and sick indoors. Seek care if breathing is difficult.</li>
                </ul>
              </div>
            </div>
          </div>
        )}

        {/* Location selector + geolocation */}
        <section className="bg-white rounded-xl shadow-sm border border-slate-100 p-4">
          <div className="flex items-center justify-between mb-3">
            <h2 className="font-semibold text-slate-700 flex items-center gap-2">
              <Crosshair className="w-4 h-4 text-sky-600" /> Your Location
            </h2>
            <button
              onClick={requestLocation}
              disabled={locStatus === 'locating'}
              className="text-xs text-sky-700 border border-sky-200 hover:bg-sky-50 px-2.5 py-1 rounded-lg flex items-center gap-1 disabled:opacity-60"
            >
              {locStatus === 'locating' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Crosshair className="w-3.5 h-3.5" />}
              {userLoc ? 'Recenter' : 'Use my location'}
            </button>
          </div>
          <div className="flex flex-col sm:flex-row gap-2">
            <select
              value={selectedId ?? ''}
              onChange={e => setSelectedId(Number(e.target.value))}
              className="flex-1 px-3 py-2 border border-slate-200 rounded-lg bg-slate-50 focus:ring-2 focus:ring-sky-400 outline-none"
            >
              {stations.map(s => (
                <option key={s.id} value={s.id}>
                  {s.name} {s.wildfire_smoke ? '🔥' : ''}
                </option>
              ))}
            </select>
          </div>
          {userLoc && locStatus === 'ok' && (
            <p className="text-xs text-slate-500 mt-2 flex items-center gap-1">
              <MapPin className="w-3.5 h-3.5 text-emerald-600" />
              Using your live position ({userLoc.lat.toFixed(3)}, {userLoc.lng.toFixed(3)}).
            </p>
          )}
          {locStatus === 'denied' && (
            <p className="text-xs text-amber-600 mt-2">Location denied — showing stored station list.</p>
          )}
        </section>

        {/* Dashboard: big AQI */}
        {selected && (
          <section className="rounded-xl shadow-sm border border-slate-100 overflow-hidden">
            <div className={`p-5 ${selectedInfo.bg} ${selectedInfo.text}`}>
              <div className="flex items-center justify-between">
                <div>
                  <div className="text-sm font-medium opacity-80 flex items-center gap-1">
                    <MapPin className="w-4 h-4" /> {selected.name}
                  </div>
                  <div className="text-xs opacity-70">Updated {fmtTime(selected.last_updated)}</div>
                </div>
                {selected.wildfire_smoke && (
                  <span className="bg-red-600 text-white text-[11px] font-bold px-2 py-1 rounded-full flex items-center gap-1">
                    <Flame className="w-3 h-3" /> SMOKE
                  </span>
                )}
              </div>
              <div className="flex items-end gap-4 mt-3">
                <div
                  className="text-7xl font-black leading-none rounded-2xl px-4 py-2 text-white"
                  style={hexToStyle(selectedInfo.color)}
                >
                  {selected.latest_aqi ?? '—'}
                </div>
                <div className="pb-1">
                  <div className="text-xl font-bold">{selectedInfo.category}</div>
                  <div className="text-xs opacity-75">AQI · US EPA scale</div>
                </div>
              </div>
            </div>
            <div className="bg-white p-4 grid grid-cols-3 gap-2 text-center">
              {POLLUTANTS.map(p => {
                const val = latestReading ? (latestReading[p.key] as number | null) : null;
                return (
                  <div key={p.key} className="rounded-lg bg-slate-50 py-2">
                    <div className="flex items-center justify-center gap-1 text-slate-500 text-xs mb-0.5">{p.icon}{p.label}</div>
                    <div className="font-bold text-slate-800">{val ?? '—'}</div>
                    <div className="text-[10px] text-slate-400">µg/m³</div>
                  </div>
                );
              })}
            </div>
            <div className="bg-white px-4 pb-4 -mt-2">
              <div className="rounded-lg border border-slate-100 p-3 text-sm text-slate-700">
                <div className="flex items-center gap-2 font-semibold mb-1 text-slate-800">
                  <ShieldCheck className="w-4 h-4 text-sky-600" /> Headline Advice
                </div>
                <p>{selectedInfo.advice}</p>
                {latestReading?.dominant_pollutant && (
                  <p className="text-xs text-slate-500 mt-1">
                    Dominant pollutant: <strong>{dominantLabel(latestReading.dominant_pollutant)}</strong>
                  </p>
                )}
              </div>
            </div>
          </section>
        )}

        {/* Health advice by group (expandable) */}
        <section className="bg-white rounded-xl shadow-sm border border-slate-100 p-4">
          <h2 className="font-semibold text-slate-700 mb-3 flex items-center gap-2">
            <HeartPulse className="w-4 h-4 text-rose-600" /> Health Advice by Group
          </h2>
          <div className="space-y-2">
            {GROUPS.map((g, idx) => {
              const a = advice[g.key];
              const open = idx === 0;
              return (
                <details key={g.key} open={open} className="group rounded-lg border border-slate-100">
                  <summary className="flex items-center justify-between cursor-pointer p-3 list-none">
                    <span className="flex items-center gap-2 font-medium text-slate-700">
                      {g.icon} {g.label}
                    </span>
                    <span className="flex items-center gap-2">
                      {a && (
                        <span className="text-xs font-semibold px-2 py-0.5 rounded-full" style={{ backgroundColor: a.color, color: '#fff' }}>
                          {a.category}
                        </span>
                      )}
                      <ChevronDown className="w-4 h-4 text-slate-400 group-open:rotate-180 transition" />
                    </span>
                  </summary>
                  <div className="px-3 pb-3 text-sm text-slate-600">
                    {a ? a.advice : 'Loading advice…'}
                  </div>
                </details>
              );
            })}
          </div>
        </section>

        {/* Stats */}
        {stats && (
          <section className="grid grid-cols-3 gap-3">
            <StatCard icon={<Radio className="w-5 h-5 text-sky-600" />} label="Stations" value={String(stats.stations)} />
            <StatCard icon={<Activity className="w-5 h-5 text-violet-600" />} label="Avg AQI" value={String(stats.avg_aqi)} />
            <StatCard icon={<Flame className="w-5 h-5 text-red-600" />} label="Smoke Alerts" value={String(stats.smoke_alerts)} />
          </section>
        )}

        {/* Active alerts */}
        {alerts.length > 0 && (
          <section className="bg-white rounded-xl shadow-sm border border-slate-100 p-4">
            <h2 className="font-semibold text-slate-700 mb-3 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-red-600" /> Active Alerts ({alerts.length})
            </h2>
            <div className="space-y-2">
              {alerts.map(a => (
                <button
                  key={a.station_id}
                  onClick={() => { setSelectedId(a.station_id); window.scrollTo({ top: 0, behavior: 'smooth' }); }}
                  className="w-full text-left rounded-lg border border-red-100 bg-red-50 p-3 hover:bg-red-100 transition"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-red-800 flex items-center gap-1">
                      {a.wildfire_smoke && <Flame className="w-4 h-4" />} {a.name}
                    </span>
                    <span className="font-bold text-red-900">{a.aqi}</span>
                  </div>
                  <p className="text-xs text-red-700 mt-1">{a.advice}</p>
                </button>
              ))}
            </div>
          </section>
        )}

        {/* Nearby stations */}
        <section className="bg-white rounded-xl shadow-sm border border-slate-100 p-4">
          <h2 className="font-semibold text-slate-700 mb-3 flex items-center gap-2">
            <MapPin className="w-4 h-4 text-emerald-600" /> Nearby Stations
            {userLoc && <span className="text-xs font-normal text-slate-400">(by distance)</span>}
          </h2>
          <div className="space-y-2">
            {(userLoc ? nearest : stations).map(s => {
              const info = aqiInfo(s.latest_aqi ?? null);
              const dist = 'distance_km' in s ? (s as NearestStation).distance_km : null;
              return (
                <div
                  key={s.id}
                  className={`flex items-center justify-between rounded-lg border p-3 ${selectedId === s.id ? 'border-sky-300 bg-sky-50' : 'border-slate-100 hover:bg-slate-50'}`}
                >
                  <div className="min-w-0">
                    <div className="font-medium text-slate-800 flex items-center gap-1 truncate">
                      {s.name}
                      {s.wildfire_smoke && <Flame className="w-3.5 h-3.5 text-red-500 shrink-0" />}
                    </div>
                    <div className="text-xs text-slate-500">
                      {dist != null ? `${dist.toFixed(1)} km · ` : ''}{info.category} · {fmtTime(s.last_updated)}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-lg font-black w-10 text-center rounded-md text-white py-0.5" style={hexToStyle(info.color)}>
                      {s.latest_aqi ?? '—'}
                    </span>
                    {selectedId !== s.id && (
                      <button
                        onClick={() => setSelectedId(s.id)}
                        className="text-xs text-sky-700 border border-sky-200 rounded-lg px-2 py-1 hover:bg-sky-100"
                      >
                        Use
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
            {(userLoc ? nearest : stations).length === 0 && (
              <p className="text-sm text-slate-500">No stations found.</p>
            )}
          </div>
        </section>

        {/* Recent readings for selected */}
        {selected && readings.length > 0 && (
          <section className="bg-white rounded-xl shadow-sm border border-slate-100 p-4">
            <h2 className="font-semibold text-slate-700 mb-3 flex items-center gap-2">
              <Thermometer className="w-4 h-4 text-slate-500" /> Recent Readings · {selected.name}
            </h2>
            <div className="space-y-1.5">
              {readings.slice(0, 5).map(r => {
                const info = aqiInfo(r.aqi);
                return (
                  <div key={r.id} className="flex items-center justify-between text-sm">
                    <span className="text-slate-500">{fmtTime(r.recorded_at)}</span>
                    <span className="flex items-center gap-1.5">
                      {r.wildfire_smoke && <Flame className="w-3.5 h-3.5 text-red-500" />}
                      <span className="font-semibold" style={{ color: info.color }}>{r.aqi}</span>
                      <span className="text-xs text-slate-400">{dominantLabel(r.dominant_pollutant)}</span>
                    </span>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {/* Citizen report */}
        <section className="bg-white rounded-xl shadow-sm border border-slate-100 p-4">
          <div className="flex items-center justify-between">
            <h2 className="font-semibold text-slate-700 flex items-center gap-2">
              <Send className="w-4 h-4 text-sky-600" /> Report Conditions
            </h2>
            <button
              onClick={() => setReportOpen(o => !o)}
              className="text-xs text-sky-700 border border-sky-200 rounded-lg px-2.5 py-1 hover:bg-sky-50"
            >
              {reportOpen ? 'Close' : 'Open form'}
            </button>
          </div>
          <p className="text-xs text-slate-500 mt-1">Seeing haze or smoke? Help your neighbors by reporting it.</p>

          {reportOpen && (
            <div className="mt-3 space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Location name</label>
                <input
                  value={report.location_name}
                  onChange={e => setReport({ ...report, location_name: e.target.value })}
                  placeholder={selected?.name ?? 'e.g. Kawangware'}
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg focus:ring-2 focus:ring-sky-400 outline-none"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">Observed AQI (optional)</label>
                  <input
                    type="number" min={0} max={500}
                    value={report.observed_aqi}
                    onChange={e => setReport({ ...report, observed_aqi: e.target.value })}
                    placeholder="0–500"
                    className="w-full px-3 py-2 border border-slate-200 rounded-lg focus:ring-2 focus:ring-sky-400 outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">Visibility</label>
                  <select
                    value={report.visibility}
                    onChange={e => setReport({ ...report, visibility: e.target.value as any })}
                    className="w-full px-3 py-2 border border-slate-200 rounded-lg focus:ring-2 focus:ring-sky-400 outline-none bg-white"
                  >
                    <option value="clear">Clear</option>
                    <option value="hazy">Hazy</option>
                    <option value="severe">Severe / smoky</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Notes (optional)</label>
                <textarea
                  value={report.notes}
                  onChange={e => setReport({ ...report, notes: e.target.value })}
                  rows={2}
                  placeholder="Anything else you observe…"
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg focus:ring-2 focus:ring-sky-400 outline-none resize-none"
                />
              </div>
              <button
                onClick={submitReport}
                disabled={reportBusy}
                className="w-full bg-sky-600 text-white py-2.5 rounded-lg font-semibold hover:bg-sky-700 disabled:opacity-60 flex items-center justify-center gap-2"
              >
                {reportBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                Submit Report
              </button>
              {reportMsg && <p className="text-sm text-center text-slate-600">{reportMsg}</p>}
            </div>
          )}
        </section>

        <footer className="text-center text-xs text-slate-400 py-4">
          Antorm • AirWatch — open-source community air-quality monitoring.
          <br />Data is illustrative; consult official sources during emergencies.
        </footer>
      </main>

      {/* Floating report button (mobile-first) */}
      <button
        onClick={() => { setReportOpen(true); window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' }); }}
        className="sm:hidden fixed bottom-4 right-4 z-40 bg-sky-600 text-white rounded-full shadow-lg px-4 py-3 flex items-center gap-2 font-semibold"
      >
        <Send className="w-4 h-4" /> Report
      </button>
    </div>
  );
}

function StatCard({ icon, label, value }: { icon: React.ReactNode; label: string; value: string }) {
  return (
    <div className="bg-white rounded-xl shadow-sm border border-slate-100 p-3 text-center">
      <div className="flex justify-center mb-1">{icon}</div>
      <div className="text-2xl font-black text-slate-800">{value}</div>
      <div className="text-[11px] text-slate-500">{label}</div>
    </div>
  );
}

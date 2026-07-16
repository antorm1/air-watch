"""Pydantic models for AirWatch API."""
from typing import Optional, Literal
from pydantic import BaseModel, Field


class Station(BaseModel):
    id: int
    name: str
    lat: float
    lng: float


class StationOut(Station):
    latest_aqi: Optional[int] = None
    category: Optional[str] = None
    wildfire_smoke: bool = False
    last_updated: Optional[str] = None


class NearestStationOut(StationOut):
    distance_km: float


class Reading(BaseModel):
    id: int
    station_id: int
    aqi: int
    pm25: Optional[float] = None
    pm10: Optional[float] = None
    o3: Optional[float] = None
    wildfire_smoke: bool = False
    recorded_at: str
    dominant_pollutant: Optional[str] = None
    category: Optional[str] = None
    color: Optional[str] = None
    advice: Optional[str] = None


class ReadingCreate(BaseModel):
    station_id: Optional[int] = None
    name: Optional[str] = None
    lat: Optional[float] = None
    lng: Optional[float] = None
    aqi: int = Field(..., ge=0, le=500)
    pm25: Optional[float] = None
    pm10: Optional[float] = None
    o3: Optional[float] = None
    wildfire_smoke: bool = False


class CitizenReport(BaseModel):
    id: int
    location_name: str
    lat: float
    lng: float
    observed_aqi: Optional[int] = None
    visibility: str
    notes: Optional[str] = None
    created_at: str


class CitizenReportCreate(BaseModel):
    location_name: str
    lat: float
    lng: float
    observed_aqi: Optional[int] = Field(None, ge=0, le=500)
    visibility: Literal["hazy", "clear", "severe"] = "hazy"
    notes: Optional[str] = None


class AlertOut(BaseModel):
    station_id: int
    name: str
    aqi: int
    category: str
    color: str
    advice: str
    wildfire_smoke: bool
    reason: str


class HealthAdviceOut(BaseModel):
    group: str
    aqi: int
    category: str
    color: str
    advice: str


class StatsOut(BaseModel):
    stations: int
    avg_aqi: float
    smoke_alerts: int

#!/usr/bin/env python3
"""Holt die Radfahrten von Strava und schreibt site/data.json für das Dashboard.

Zugangsdaten kommen aus Umgebungsvariablen (GitHub Actions) oder aus der
lokalen Datei .env, die scripts/strava_auth.py anlegt:
    STRAVA_CLIENT_ID, STRAVA_CLIENT_SECRET, STRAVA_REFRESH_TOKEN

Veröffentlicht werden nur Datum, Kilometer, Fahrzeit, Höhenmeter und
Indoor/Draußen jeder Fahrt - keine GPS-Daten, Orte oder Titel.
"""

from __future__ import annotations

import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CONFIG_FILE = ROOT / "config.json"
ENV_FILE = ROOT / ".env"
OUT_FILE = ROOT / "site" / "data.json"

API = "https://www.strava.com/api/v3"
TOKEN_URL = "https://www.strava.com/oauth/token"
PER_PAGE = 200
CREDENTIAL_KEYS = ("STRAVA_CLIENT_ID", "STRAVA_CLIENT_SECRET", "STRAVA_REFRESH_TOKEN")

ERROR_HINTS = {
    400: "\nDer Zugang ist ungültig. Führe `python scripts/strava_auth.py` erneut aus "
         "und aktualisiere die GitHub-Secrets.",
    401: "\nDer Zugang ist abgelaufen oder ungültig. Führe `python scripts/strava_auth.py` "
         "erneut aus und aktualisiere die GitHub-Secrets.",
    429: "\nStrava-Abruflimit erreicht. Beim nächsten Lauf klappt es wieder.",
}


# ---------------------------------------------------------------- Konfiguration

def load_config() -> dict:
    cfg = json.loads(CONFIG_FILE.read_text(encoding="utf-8"))
    cfg.setdefault("goal_km", 10000)
    cfg.setdefault("year", None)
    cfg.setdefault("sport_types", ["Ride", "VirtualRide", "GravelRide", "MountainBikeRide"])
    cfg.setdefault("timezone", "Europe/Berlin")
    return cfg


def target_year(cfg: dict) -> int:
    """Zieljahr aus config.json; ohne Angabe das laufende Kalenderjahr."""
    if cfg.get("year"):
        return int(cfg["year"])
    try:
        from zoneinfo import ZoneInfo
        return datetime.now(ZoneInfo(cfg["timezone"])).year
    except Exception:  # z. B. Windows ohne tzdata-Paket: Systemzeit genügt
        return datetime.now().year


def read_env_file() -> dict[str, str]:
    values: dict[str, str] = {}
    if ENV_FILE.exists():
        for line in ENV_FILE.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                key, value = line.split("=", 1)
                values[key.strip()] = value.strip().strip("\"'")
    return values


def update_env_value(key: str, value: str) -> None:
    lines = ENV_FILE.read_text(encoding="utf-8").splitlines()
    lines = [f"{key}={value}" if line.split("=", 1)[0].strip() == key else line for line in lines]
    ENV_FILE.write_text("\n".join(lines) + "\n", encoding="utf-8")


def credentials() -> tuple[dict[str, str], bool]:
    """Liefert die Zugangsdaten und ob sie aus der lokalen .env stammen."""
    file_values = read_env_file()
    creds = {k: os.environ.get(k) or file_values.get(k, "") for k in CREDENTIAL_KEYS}
    missing = [k for k, v in creds.items() if not v]
    if missing:
        sys.exit(
            "Fehlende Strava-Zugangsdaten: " + ", ".join(missing) + "\n"
            "Lokal zuerst `python scripts/strava_auth.py` ausführen, "
            "auf GitHub die Repository-Secrets anlegen (siehe README)."
        )
    from_file = not os.environ.get("STRAVA_REFRESH_TOKEN") and bool(file_values)
    return creds, from_file


# ---------------------------------------------------------------- Strava-API

def request_json(url: str, data: dict | None = None, token: str | None = None):
    headers = {"Accept": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    body = urllib.parse.urlencode(data).encode() if data is not None else None
    req = urllib.request.Request(url, data=body, headers=headers, method="POST" if body else "GET")
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            return json.load(resp)
    except urllib.error.HTTPError as err:
        detail = err.read().decode("utf-8", "replace")[:300]
        sys.exit(f"Strava antwortet mit {err.code} ({url.split('?')[0]}): {detail}"
                 + ERROR_HINTS.get(err.code, ""))
    except urllib.error.URLError as err:
        sys.exit(f"Strava ist nicht erreichbar: {err.reason}")


def get_access_token(creds: dict[str, str], from_env_file: bool) -> str:
    tok = request_json(TOKEN_URL, data={
        "client_id": creds["STRAVA_CLIENT_ID"],
        "client_secret": creds["STRAVA_CLIENT_SECRET"],
        "grant_type": "refresh_token",
        "refresh_token": creds["STRAVA_REFRESH_TOKEN"],
    })
    new_refresh = tok.get("refresh_token")
    if new_refresh and new_refresh != creds["STRAVA_REFRESH_TOKEN"]:
        if from_env_file:
            update_env_value("STRAVA_REFRESH_TOKEN", new_refresh)
            print("Strava hat einen neuen Refresh-Token ausgegeben, .env ist aktualisiert.")
        else:
            # Den Token selbst nie ausgeben: GitHub-Logs öffentlicher Repos sind lesbar.
            print("::warning::Strava hat einen neuen Refresh-Token ausgegeben. Falls ein späterer "
                  "Lauf mit 401 scheitert: scripts/strava_auth.py erneut ausführen und das "
                  "Secret STRAVA_REFRESH_TOKEN aktualisieren.")
    return tok["access_token"]


def fetch_activities(token: str, after: datetime) -> list[dict]:
    activities: list[dict] = []
    page = 1
    while True:
        query = urllib.parse.urlencode({
            "after": int(after.timestamp()), "per_page": PER_PAGE, "page": page,
        })
        batch = request_json(f"{API}/athlete/activities?{query}", token=token)
        activities.extend(batch)
        if len(batch) < PER_PAGE:
            return activities
        page += 1


# ---------------------------------------------------------------- Aufbereitung

def parse_utc(value: str) -> datetime:
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def to_ride(activity: dict, sport_types: set[str]) -> dict | None:
    """Wandelt eine Strava-Aktivität in eine Fahrt um (None = nicht mitzählen)."""
    sport = activity.get("sport_type") or activity.get("type")
    km = (activity.get("distance") or 0) / 1000
    if sport not in sport_types or km <= 0:
        return None
    start = parse_utc(activity["start_date"])
    duration = max(activity.get("elapsed_time") or 0, activity.get("moving_time") or 0, 60)
    return {
        "date": activity["start_date_local"][:10],
        "km": round(km, 2),
        "indoor": sport == "VirtualRide" or bool(activity.get("trainer")),
        "min": round((activity.get("moving_time") or 0) / 60),
        "hm": round(activity.get("total_elevation_gain") or 0),
        "_start": start,
        "_end": start + timedelta(seconds=duration),
        "_virtual": sport == "VirtualRide",
    }


def overlaps(a: dict, b: dict) -> bool:
    """Zwei Aufzeichnungen derselben Fahrt: Zeiträume decken sich zu mind. 50 %."""
    shared = (min(a["_end"], b["_end"]) - max(a["_start"], b["_start"])).total_seconds()
    shorter = min((a["_end"] - a["_start"]).total_seconds(),
                  (b["_end"] - b["_start"]).total_seconds())
    return shared >= 0.5 * shorter


def drop_duplicates(rides: list[dict]) -> tuple[list[dict], list[dict]]:
    """Behält pro Fahrt eine Aufzeichnung: Zwift (VirtualRide) vor Uhr, sonst die längere."""
    kept: list[dict] = []
    dropped: list[dict] = []
    for ride in sorted(rides, key=lambda r: r["_start"]):
        twin_pos = next((i for i in range(len(kept) - 1, max(len(kept) - 6, -1), -1)
                         if overlaps(kept[i], ride)), None)
        if twin_pos is None:
            kept.append(ride)
            continue
        twin = kept[twin_pos]
        if (ride["_virtual"], ride["km"]) > (twin["_virtual"], twin["km"]):
            kept[twin_pos] = ride
            dropped.append(twin)
        else:
            dropped.append(ride)
    kept.sort(key=lambda r: r["_start"])
    return kept, dropped


def public(ride: dict) -> dict:
    return {k: v for k, v in ride.items() if not k.startswith("_")}


def build_payload(activities: list[dict], cfg: dict, year: int, source: str) -> dict:
    sport_types = set(cfg["sport_types"])
    rides = [r for r in (to_ride(a, sport_types) for a in activities) if r]
    rides, dropped = drop_duplicates(rides)

    def of_year(items: list[dict], y: int) -> list[dict]:
        return [r for r in items if r["date"].startswith(f"{y}-")]

    return {
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z"),
        "source": source,
        "goal_km": cfg["goal_km"],
        "year": year,
        "rides": [public(r) for r in of_year(rides, year)],
        "prev_year": [public(r) for r in of_year(rides, year - 1)],
        "duplicates_ignored": len(of_year(dropped, year)),
    }


def write_payload(payload: dict) -> None:
    OUT_FILE.parent.mkdir(parents=True, exist_ok=True)
    OUT_FILE.write_text(json.dumps(payload, ensure_ascii=False, indent=1), encoding="utf-8")
    total = sum(r["km"] for r in payload["rides"])
    total_de = f"{total:,.0f}".replace(",", ".")
    print(f"{payload['year']}: {len(payload['rides'])} Fahrten, {total_de} km "
          f"({payload['duplicates_ignored']} doppelte Aufzeichnungen ignoriert) -> {OUT_FILE.name}")


def main() -> None:
    cfg = load_config()
    year = target_year(cfg)
    creds, from_env_file = credentials()
    token = get_access_token(creds, from_env_file)
    # Ab 31.12. des Vorvorjahres laden, damit das Vorjahr komplett ist (Zeitzonen-Puffer).
    after = datetime(year - 1, 1, 1, tzinfo=timezone.utc) - timedelta(days=1)
    activities = fetch_activities(token, after)
    write_payload(build_payload(activities, cfg, year, source="strava"))


if __name__ == "__main__":
    main()

#!/usr/bin/env python3
"""Erzeugt Beispieldaten in site/data.json, um das Dashboard ohne Strava anzusehen.

Die Beispielfahrten laufen durch dieselbe Aufbereitung wie echte Strava-Daten,
inklusive Filter nach Sportart und Duplikat-Erkennung.
"""

from __future__ import annotations

import random
import sys
from datetime import date, datetime, timedelta
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import fetch_strava as fs  # noqa: E402

DEMO_DAYS = 560   # Standard: Start vor gut anderthalb Jahren; Aufruf mit Zahl ändert das


def activity(act_id: int, sport: str, km: float, local: datetime, speed: float,
             elevation: float, trainer: bool = False) -> dict:
    moving = km / speed * 3600
    utc = local - timedelta(hours=1)
    return {
        "id": act_id,
        "sport_type": sport,
        "type": sport,
        "distance": km * 1000,
        "moving_time": int(moving),
        "elapsed_time": int(moving * 1.08),
        "total_elevation_gain": elevation,
        "start_date": utc.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "start_date_local": local.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "trainer": trainer,
        "manual": False,
    }


def fake_activities(first: date, last: date, seed: int = 7) -> list[dict]:
    rnd = random.Random(seed)
    acts: list[dict] = []
    day = first
    while day <= last:
        weekend = day.weekday() >= 5
        winter = day.month in (11, 12, 1, 2, 3)
        if rnd.random() < (0.72 if weekend else 0.46):
            indoor = rnd.random() < (0.7 if winter else 0.12)
            km = rnd.uniform(22, 48) if indoor else rnd.uniform(30, 65) * (1.6 if weekend else 1)
            local = datetime(day.year, day.month, day.day, 9 if weekend else 18, rnd.randint(0, 45))
            if indoor:
                acts.append(activity(len(acts) + 1, "VirtualRide", km, local, 31, km * 6))
                if rnd.random() < 0.05:  # Uhr lief beim Zwiften mit -> doppelte Aufzeichnung
                    acts.append(activity(len(acts) + 1, "Ride", km * 0.92,
                                         local + timedelta(minutes=1), 29, 0, trainer=True))
            else:
                sport = "GravelRide" if rnd.random() < 0.15 else "Ride"
                acts.append(activity(len(acts) + 1, sport, km, local, 26, km * 9))
        if rnd.random() < 0.08:  # Läufe zählen nicht mit
            acts.append(activity(len(acts) + 1, "Run", rnd.uniform(5, 12),
                                 datetime(day.year, day.month, day.day, 7), 11, 40))
        day += timedelta(days=1)
    return acts


def main() -> None:
    """Simuliert eine Weltumrundung, die vor DEMO_DAYS Tagen begonnen hat."""
    days = int(sys.argv[1]) if len(sys.argv) > 1 else DEMO_DAYS
    cfg = dict(fs.load_config())
    start = date.today() - timedelta(days=days)
    cfg["start_date"] = start.isoformat()
    acts = fake_activities(start, date.today())
    fs.write_payload(fs.build_payload(acts, cfg, source="demo"))


if __name__ == "__main__":
    main()

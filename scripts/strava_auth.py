#!/usr/bin/env python3
"""Einmalige Strava-Anmeldung für das Dashboard.

Öffnet die Strava-Freigabeseite im Browser, nimmt die Antwort auf
http://127.0.0.1:8765/callback entgegen und speichert Client-ID,
Client-Secret und Refresh-Token in der Datei .env im Projektordner.
Die .env steht in .gitignore und landet nie im Repository.
"""

from __future__ import annotations

import re
import secrets
import sys
import time
import urllib.parse
import webbrowser
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from fetch_strava import ENV_FILE, TOKEN_URL, request_json  # noqa: E402

PORT = 8765
REDIRECT_URI = f"http://127.0.0.1:{PORT}/callback"
SCOPE = "read,activity:read_all"
TIMEOUT_S = 300

PAGE = """<!doctype html><meta charset="utf-8"><title>Strava-Anmeldung</title>
<body style="font:16px/1.5 system-ui,sans-serif;padding:3rem;max-width:34rem">
<h1 style="font-size:1.3rem">{title}</h1><p>{text}</p></body>"""


def wait_for_callback(auth_url: str) -> dict[str, str]:
    received: dict[str, str] = {}

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):  # noqa: N802 (Name von http.server vorgegeben)
            parsed = urllib.parse.urlparse(self.path)
            if parsed.path != "/callback":
                self.send_error(404)
                return
            received.update({k: v[0] for k, v in urllib.parse.parse_qs(parsed.query).items()})
            ok = "code" in received
            body = PAGE.format(
                title="Fertig" if ok else "Das hat nicht geklappt",
                text="Du kannst dieses Fenster schließen und zum Terminal zurückkehren."
                if ok else "Die Details stehen im Terminal.",
            ).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *args):  # keine Zugriffsprotokolle im Terminal
            pass

    try:
        server = HTTPServer(("127.0.0.1", PORT), Handler)
    except OSError:
        sys.exit(f"Port {PORT} ist belegt. Schließe das Programm, das ihn nutzt, und starte neu.")
    server.timeout = 2

    print("\nGleich öffnet sich Strava im Browser. Dort auf „Autorisieren“ klicken.")
    print("Falls sich nichts öffnet, diese Adresse im Browser aufrufen:\n")
    print(f"  {auth_url}\n")
    webbrowser.open(auth_url)

    deadline = time.monotonic() + TIMEOUT_S
    with server:
        while not received and time.monotonic() < deadline:
            server.handle_request()
    if not received:
        sys.exit("Keine Antwort von Strava innerhalb von 5 Minuten. Bitte erneut starten.")
    return received


def main() -> None:
    print("Strava-Anmeldung für das 10.000-km-Dashboard")
    print("Client-ID und Client-Secret stehen unter https://www.strava.com/settings/api\n")
    client_id = input("Client-ID: ").strip()
    # Normale Eingabe statt getpass: getpass bricht in manchen Terminals beim Einfügen ab.
    client_secret = input("Client-Secret (einfügen mit Rechtsklick oder Strg+V): ").strip()
    if not client_id.isdigit():
        sys.exit("Die Client-ID besteht nur aus Ziffern, z. B. 307460.")
    if not re.fullmatch(r"[0-9a-f]{40}", client_secret):
        sys.exit("Das sieht nicht nach einem Strava-Client-Secret aus (40 Zeichen, nur 0-9 und a-f). "
                 "Bitte erneut starten und das Secret vollständig einfügen.")

    state = secrets.token_urlsafe(16)
    auth_url = "https://www.strava.com/oauth/authorize?" + urllib.parse.urlencode({
        "client_id": client_id,
        "redirect_uri": REDIRECT_URI,
        "response_type": "code",
        "approval_prompt": "force",
        "scope": SCOPE,
        "state": state,
    })
    answer = wait_for_callback(auth_url)

    if answer.get("error"):
        sys.exit(f"Strava hat die Freigabe abgelehnt ({answer['error']}).")
    if answer.get("state") != state:
        sys.exit("Die Antwort passt nicht zu dieser Anmeldung (state stimmt nicht). Bitte erneut starten.")
    granted = set(answer.get("scope", "").split(","))
    if "activity:read_all" not in granted:
        sys.exit("Die Berechtigung „Daten zu deinen Aktivitäten lesen, die nur für dich sichtbar sind“ "
                 "fehlt. Ohne sie fehlen private Fahrten im Zähler. Bitte erneut starten und "
                 "alle Häkchen gesetzt lassen.")

    tok = request_json(TOKEN_URL, data={
        "client_id": client_id,
        "client_secret": client_secret,
        "code": answer["code"],
        "grant_type": "authorization_code",
    })

    ENV_FILE.write_text(
        "# Strava-Zugang für scripts/fetch_strava.py. Nicht ins Repository übernehmen.\n"
        f"STRAVA_CLIENT_ID={client_id}\n"
        f"STRAVA_CLIENT_SECRET={client_secret}\n"
        f"STRAVA_REFRESH_TOKEN={tok['refresh_token']}\n",
        encoding="utf-8",
    )
    name = (tok.get("athlete") or {}).get("firstname", "")
    print(f"\nAngemeldet{' als ' + name if name else ''}. Die Zugangsdaten stehen in {ENV_FILE}.")
    print("Nächster Schritt: `python scripts/fetch_strava.py` holt deine Fahrten.")
    print("Für GitHub die drei Werte aus .env als Repository-Secrets anlegen (siehe README).")


if __name__ == "__main__":
    main()

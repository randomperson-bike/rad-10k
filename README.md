# 10.000 km – Rad-Dashboard

Zählt alle Radkilometer des Jahres, egal ob mit Zwift drinnen oder mit der Garmin draußen, und zeigt sie gegen das Ziel von 10.000 km.

```
Zwift ───────────── Auto-Sync ─────────┐
                                       ├──► Strava ──► GitHub Actions (stündlich) ──► GitHub Pages
Garmin ──► Garmin Connect ── Auto-Sync ┘               scripts/fetch_strava.py          site/
```

**Das Dashboard zeigt:**

- Kilometerzähler mit Fortschrittsbalken und Planmarke für heute
- Vorsprung oder Rückstand zum Plan, auch in Tagen
- den nötigen Tagesschnitt für den Rest des Jahres
- die aktuelle Woche, die Hochrechnung auf den 31.12. und die Wochen-Serie
- kumulierte Kilometer im Vergleich zu Plan und Vorjahr
- Monatsbalken, getrennt nach indoor und draußen
- Meilensteine und die letzten Fahrten

## Dateien

| Datei | Zweck |
|---|---|
| `config.json` | Ziel, Jahr, welche Sportarten zählen |
| `scripts/strava_auth.py` | einmalige Strava-Anmeldung, schreibt `.env` |
| `scripts/fetch_strava.py` | holt die Fahrten, filtert Duplikate, schreibt `site/data.json` |
| `scripts/demo_data.py` | Beispieldaten zum Ausprobieren ohne Strava |
| `site/` | das Dashboard (HTML, CSS, JS, keine Abhängigkeiten) |
| `.github/workflows/update.yml` | stündlicher Abruf und Veröffentlichung |

## Einrichtung

### 1. Strava-App anlegen (einmalig, 3 Minuten)

1. <https://www.strava.com/settings/api> öffnen.
2. Ausfüllen:
   - **Application Name**: z. B. `10k Dashboard`. Das Wort „Strava“ ist im Namen nicht erlaubt.
   - **Category**: z. B. `Visualizer`
   - **Website**: beliebig, z. B. dein GitHub-Profil
   - **Authorization Callback Domain**: `localhost`
3. Ein Icon hochladen (Pflicht, irgendein Bild genügt).
4. Danach stehen auf der Seite **Client ID** und **Client Secret**.

### 2. Lokal anmelden und testen

```powershell
cd $env:USERPROFILE\Projekte\rad-10k
python scripts\strava_auth.py
```

Das Skript fragt nach Client-ID und Client-Secret und öffnet dann Strava im Browser. Dort auf **Autorisieren** klicken und alle Häkchen gesetzt lassen. Ohne die Berechtigung für private Aktivitäten fehlen Fahrten, die nur für dich sichtbar sind. Die Zugangsdaten landen in `.env`. Die Datei steht in `.gitignore` und kommt nie ins Repository.

```powershell
python scripts\fetch_strava.py
python -m http.server 8000 -d site
```

Jetzt <http://localhost:8000> öffnen. Die Seite muss über einen Server laufen, ein Doppelklick auf `index.html` reicht nicht.

### 3. GitHub-Repository anlegen

1. Auf GitHub ein neues Repository `rad-10k` anlegen: **Public**, ohne README.
   GitHub Pages ist im kostenlosen Tarif nur für öffentliche Repositories verfügbar.
2. **Settings → Secrets and variables → Actions → New repository secret**, dreimal.
   Die Werte stehen in `.env`:
   - `STRAVA_CLIENT_ID`
   - `STRAVA_CLIENT_SECRET`
   - `STRAVA_REFRESH_TOKEN`
3. **Settings → Pages → Build and deployment → Source: GitHub Actions**.
4. Hochladen:

```powershell
git init -b main
git add .
git commit -m "10.000-km-Dashboard"
git remote add origin https://github.com/DEIN-NAME/rad-10k.git
git push -u origin main
```

Der Push startet den ersten Lauf. Danach läuft der Job stündlich. Unter **Actions → Dashboard aktualisieren → Run workflow** lässt er sich auch von Hand starten.

Das Dashboard ist dann erreichbar unter `https://DEIN-NAME.github.io/rad-10k/`.
Am Handy die Seite öffnen und **Teilen → Zum Home-Bildschirm** wählen. Dann startet sie wie eine App.

## Einstellungen (`config.json`)

| Schlüssel | Bedeutung |
|---|---|
| `goal_km` | Jahresziel, Standard 10000 |
| `year` | `null` = laufendes Kalenderjahr (wechselt am 1.1. automatisch), oder fest z. B. `2027` |
| `sport_types` | Strava-Sportarten, die zählen. `EBikeRide` ergänzen, wenn E-Bike-Kilometer mitzählen sollen |
| `timezone` | Zeitzone für den Jahreswechsel |

Nach einer Änderung committen und pushen. Der Push löst sofort einen neuen Lauf aus.

## Doppelte Fahrten

Zwift und Garmin Connect sollten jeweils direkt mit Strava verbunden sein. Wenn die Uhr beim Zwiften mitläuft, landet dieselbe Fahrt zweimal in Strava. Das Skript erkennt das: Überschneiden sich zwei Fahrten zeitlich zu mindestens 50 %, zählt nur eine. Die Zwift-Aufzeichnung hat Vorrang, sonst gilt die längere Strecke. Wie viele Aufzeichnungen nicht gezählt wurden, steht unten auf der Seite.

## Was veröffentlicht wird

`data.json` enthält pro Fahrt nur Datum, Kilometer, Fahrzeit, Höhenmeter und ob sie indoor war. GPS-Spuren, Orte und Titel werden nicht veröffentlicht. Die Seite ist öffentlich erreichbar, aber nirgends verlinkt und für Suchmaschinen gesperrt (`noindex`).

Soll die Seite nur für dich sichtbar sein, nimm statt GitHub Pages zum Beispiel Cloudflare Pages mit Cloudflare Access als Login-Schutz. Das Skript und der Ordner `site/` bleiben dabei gleich.

## Wenn etwas nicht klappt

| Problem | Lösung |
|---|---|
| Job scheitert mit 400 oder 401 | Strava-Zugang ungültig: `python scripts\strava_auth.py` erneut ausführen und das Secret `STRAVA_REFRESH_TOKEN` mit dem neuen Wert aus `.env` überschreiben |
| Seite meldet „Daten sind … Stunden alt“ | Unter **Actions** nachsehen, welcher Schritt fehlschlägt. GitHub schickt bei Fehlern auch eine E-Mail |
| Zahl weicht von Strava ab | E-Bike-Fahrten zählen standardmäßig nicht. Doppelte Aufzeichnungen werden herausgefiltert |
| Seite bleibt leer (404) | **Settings → Pages → Source** muss auf **GitHub Actions** stehen |

GitHub pausiert Zeitpläne in Repositories, in denen sich 60 Tage nichts tut. Der Workflow setzt diese Frist bei jedem geplanten Lauf zurück, damit muss man nichts tun.

## Ohne Strava ausprobieren

```powershell
python scripts\demo_data.py
python -m http.server 8000 -d site
```

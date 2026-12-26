# הרכבת שלי

A one-tap widget for a daily Israel Railways commute. Static PWA: no server, key, login or database.

| URL | Opens |
|---|---|
| `/a/` | home to work |
| `/b/` | work to home |
| `/auto/` | direction chosen by time of day (outbound 03:00-12:00) and, if enabled, by location |

## Data
- **Timetable**: the Ministry of Transport's GTFS feed, rebuilt daily into `data/timetable.json`.
- **Delays**: estimated in `lib.js` from live train positions (Open Bus Stride, by Hasadna). Shown from 3 minutes up.
- **Not available**: platforms and cancellations. A train without a live status is showing its planned time only.

## Run
    npm test
    npm run build                       # downloads the feed (155 MB)
    node build/build-pages.mjs          # after changing the page template
    python3 -m http.server 8000

## Publish
Push to a public GitHub repo, then Settings > Pages > Source: GitHub Actions.

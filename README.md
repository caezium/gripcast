# GripCast 🏁

**Track-day conditions, anywhere.** A static web app that scores how good
conditions are for karting at any circuit or location — grip, lap-time pace and
comfort rolled into one `X/10`, wrapped in a live, time-of-day sky.

Inspired by the aesthetic of Kathy Zhou's sunset predictor, rebuilt for motorsport.

![score](https://img.shields.io/badge/score-0--10-blue)

![GripCast showing the track-day score and current weather at South Garda Karting](docs/screenshots/track-conditions.png)

| Grip and weather trends | Track search on mobile |
| --- | --- |
| <img src="docs/screenshots/weather-trends.png" width="560" alt="Grip, temperature, and precipitation trends for South Garda Karting"> | <img src="docs/screenshots/mobile-track-search.png" width="180" alt="Mobile track finder showing recent and featured kart circuits"> |

## Features

- **Track-day score (0–10)** — blends track grip (rain/temp dominant), lap-time
  pace (cold dense air = fast) and comfort into one number, with a tagline
  (`send it`, `grip city`, `wet line`, …) and a plain-language "why".
- **Density-altitude + jetting guide** — relative air density %, richer/leaner
  direction vs ISA baseline, and density altitude — turns the weather into
  2-stroke engine tuning. Plus track-temp estimate, tyre-pressure nudge and the
  **best session window** today.
- **Dynamic sky backdrop** — gradient follows the *track's local time*
  (night/dawn/day/golden/dusk), tinted by cloud, rain and temperature. Contrast
  flips automatically; clouds drift faster in wind; rain streaks; stars at night.
- **Information design** — context subtag surfaces the limiting factor, a rain
  timeline ("dry until 14:00"), wind-direction arrow, categorical precip, and a
  forecast-confidence fade on the trends graph.
- **Weather details drop-up** — real temp + feels-like, humidity, cloud, wind,
  gusts, precip, pressure, a grip/pace/comfort breakdown and dry-vs-wet line.
- **Search** — type-ahead (Photon/OSM), grouped tracks-first then places (both
  collapsible), kart circuits ranked first; accepts `lat, lon`; plus a **map view**.
- **History & forecast** — 60-day timeline + an SVG trends chart; an **hour
  scrubber** to check any hour of any day; **next strong day** finder + notify.
- **Compare** two tracks side by side · **shareable deep links** · **8 languages**
  (auto + saved) · **°C/°F & km/h/mph** · installable **PWA with cached app assets**.
- **Lap contributions** — preview lap times from an AiM logger file or paste them, then upload the lap times and session details.
- **iMessage** — verify your own number, choose a track, request CONDITIONS, and optionally schedule morning texts on selected days in the track's timezone.
- **Quick switch** — click the track name for recents, featured, near-me, share.
- **Countdown** — time to the day's next **peak-grip** window.

## Data sources

All free, no API keys:

| Purpose | Source |
| --- | --- |
| Weather (current + daily, history + forecast) | [Open-Meteo](https://open-meteo.com) |
| Type-ahead geocoding | [Photon](https://photon.komoot.io) (OSM) |
| Nearby / map circuits | [Overpass API](https://overpass-api.de) (`sport=karting`, `highway=raceway`) |
| Map tiles | [CARTO dark](https://carto.com) + OpenStreetMap |

## Run it

GripCast is now a **Vite + TypeScript + Svelte** app.
Use Node 20.19+ or 22.12+ for the frontend toolchain, and Bun 1.3.14+ for tests and the iMessage service.

```bash
npm ci
npm run dev        # http://localhost:4561
npm run build      # static bundle in dist/
npm run preview    # serve the built bundle
```

The original single-file prototype is preserved at
[`legacy/gripcast.html`](legacy/gripcast.html) for reference.

### iMessage service

Copy `imessage/.env.example` to `imessage/.env` and fill in the Photon project credentials. For a local Bun run, install the service dependencies with `bun install --frozen-lockfile` from `imessage/`; the container installs its own dependencies. The service uses Spectrum's shared-number routing; each signup receives its assigned number and must send the displayed JOIN code before its preferences activate. No verification text is sent to an unverified number.

Run `bun run start` from `imessage/`. Expose it through HTTPS and register `/api/imessage/webhook` as a Photon `normalized-events.v1` webhook. Set `SPECTRUM_WEBHOOK_SECRET` to the returned legacy `signingSecret`, then restart the service. Set the frontend's `VITE_IMESSAGE_URL` to the service's HTTPS origin and rebuild. `GRIPCAST_ALLOWED_ORIGINS` must list the exact website origins that may call the API.

The service needs one running instance and persistent SQLite storage. The container runs as a non-root user. Compose gives it a persistent `/data` volume and a read-only application filesystem; credentials are supplied at runtime and excluded from the image. From the repository root:

```bash
docker compose build
docker compose up -d
docker compose ps
curl --fail http://127.0.0.1:3000/health
docker compose down
```

Compose reads `imessage/.env` by default. Set `GRIPCAST_ENV_FILE` to use a different runtime environment file, `GRIPCAST_IMAGE` to select an image tag, and `GRIPCAST_PORT` to change the host port. Compose overrides the local `HOST`, `PORT`, and database-path defaults so that the container listens on its network interface and writes to the mounted volume. The published port is bound to the host's loopback interface; put the eventual HTTPS reverse proxy in front of it. `docker compose down` keeps the database volume; adding `--volumes` deletes it.

For another container platform, build `Dockerfile.imessage` from the repository root, provide the same runtime environment variables, and mount writable persistent storage at `/data`. Do not scale this SQLite service beyond one replica. Enable `GRIPCAST_TRUST_PROXY` only behind a proxy that overwrites `X-Forwarded-For`. `GRIPCAST_MAX_USERS` defaults to 25; changing it does not change the Photon subscription.

The image supports Linux x86-64 and ARM64. To build for an x86-64 host from an ARM Mac, run `docker buildx build --platform linux/amd64 --load -f Dockerfile.imessage -t gripcast-imessage:amd64 .`. Use `linux/arm64` and a corresponding tag for an ARM host. Choose the deployment platform before publishing an image or configuring HTTPS and the webhook URL.

Morning texts are off by default. Enabled schedules send at most once per selected local date, within an hour of the selected time. STOP pauses messages immediately, START resumes the saved preferences, and ordinary settings edits preserve a pause. Failed forecast generation is retried; a send with an uncertain acknowledgement is retained for inspection and never automatically repeated. Back up the SQLite database and restrict access to it: it contains numbers, preferences, and queued message text.

The local Mac CLI remains available: `bun run digest` only prints a forecast; `GRIPCAST_TO=… bun run send` explicitly sends one and checks its delivery in Messages' database. The public service uses Photon and does not require access to a Mac's Messages database.

### Checks

After installing both sets of dependencies, run `npm run check`, `npm run check:services`, `npm test`, and `npm run build` from the repository root. The tests use synthetic recipients and mocked outbound delivery. Weather and lap estimates are heuristics; the optional example calibration is not a model of a new visitor's driving.

With Docker running, `npm run test:container` builds the image and tests it in an isolated Compose project with synthetic credentials. It verifies HTTP authorization, webhook deduplication, non-root operation, persistent storage across container replacement, and graceful shutdown, then removes only its temporary containers and volume. It does not send messages or use the real `imessage/.env`.

### Project layout
```
src/
  lib/      score, sky, weather, geo, i18n, units, stores (typed logic)
  components/  Fx, Clouds, MapView, TrendsGraph, SearchModal
  App.svelte   orchestration + sky/clock/popups
```

## License

MIT — see [LICENSE](LICENSE).

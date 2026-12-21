# AniSchedule

A lightweight, automated anime airing schedule repository created and maintained by **SIMPLYAKIB**.

It fetches **raw**, **sub**, and **dub** schedules separately from [AnimeSchedule.net](https://www.animeschedule.net) API v3, resolves each anime's [AniList](https://anilist.co) ID, and stores clean, minimal JSON files inside a single `data/` folder using one GitHub Actions workflow.

## Credits

- **Creator & Maintainer:** SIMPLYAKIB
- **Data Sources:** [AnimeSchedule.net](https://www.animeschedule.net) API v3 and [AniList](https://anilist.co)

## Data Files (`data/`)

All generated outputs live in the `data/` folder:

- `data/all.json` — Combined schedule containing `raw`, `sub`, and `dub` groups merged by AniList `id`.
- `data/raw.json` — Original Japanese broadcast (raw) schedules only.
- `data/sub.json` — English subtitled (sub) schedules only.
- `data/dub.json` — English dubbed (dub) schedules only.
- `data/last-updated.json` — Last updated UTC timestamps for `raw`, `sub`, `dub`, and `all`.

## JSON Format

Each schedule file is an array sorted by AniList `id`, with only the `id` and a `schedule` object containing the episode list(s).

### Single-type file example (`data/sub.json`)

```json
[
  {
    "id": 21,
    "schedule": {
      "sub": [
        {
          "episode": 1181,
          "airingAt": 1798985760
        },
        {
          "episode": 1182,
          "airingAt": 1799590560
        }
      ]
    }
  }
]
```

### Combined file example (`data/all.json`)

```json
[
  {
    "id": 21,
    "schedule": {
      "raw": [
        {
          "episode": 1181,
          "airingAt": 1798985760
        }
      ],
      "sub": [
        {
          "episode": 1181,
          "airingAt": 1798985760
        }
      ],
      "dub": [
        {
          "episode": 1165,
          "airingAt": 1797958800
        }
      ]
    }
  }
]
```

### Manifest example (`data/last-updated.json`)

```json
{
  "raw": "2026-12-21T03:12:06Z",
  "sub": "2026-12-21T03:15:02Z",
  "dub": "2026-12-21T03:00:18Z",
  "all": "2026-12-21T03:15:02Z"
}
```

Delayed episodes include `"delayed": true` alongside `airingAt`. Indefinitely delayed episodes omit `airingAt` and include `"delayedIndefinitely": true`.

## GitHub Actions Workflow

A single workflow runs every 15 minutes (and can also be triggered manually from the **Actions** tab):

- `.github/workflows/update-schedules.yaml` — Runs `pnpm run update-all` to fetch **raw**, **sub**, and **dub**, rebuild `data/all.json`, update `data/last-updated.json`, and commit all five files in `data/`.

It uses smart rate limiting (staying under 120 requests/minute with `Retry-After` / backoff retries) and shares anime route lookups across `raw`, `sub`, and `dub` in each run to avoid HTTP `429` errors.

To change how often it runs, edit the `cron` line in `.github/workflows/update-schedules.yaml` (times are in UTC):

- Every 15 minutes: `'*/15 * * * *'` *(current)*
- Every 30 minutes: `'*/30 * * * *'`
- Every 1 hour: `'0 * * * *'`
- Every 4 hours: `'0 */4 * * *'`
- Once a day (midnight UTC): `'0 0 * * *'`

### Required Secrets

- `ANIMESCHEDULE_TOKEN` (required) — Secret token from AnimeSchedule.net API settings.
- `ANILIST_TOKEN` (optional) — AniList token if you want authenticated requests.

## Commands

```bash
pnpm run update-all   # Fetch raw, sub, and dub and rebuild data/all.json
pnpm run update-raw   # Fetch raw schedule only and rebuild data/all.json
pnpm run update-sub   # Fetch sub schedule only and rebuild data/all.json
pnpm run update-dub   # Fetch dub schedule only and rebuild data/all.json
pnpm run rebuild-all  # Rebuild data/all.json from existing raw/sub/dub files
```

## License

This project is licensed under the GPL-3.0 License. See [LICENSE](LICENSE) for details.

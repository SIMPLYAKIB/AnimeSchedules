# AniSchedule

A lightweight, automated anime airing schedule repository created and maintained by **SIMPLYAKIB**.

It fetches **raw**, **sub**, and **dub** schedules separately from [AnimeSchedule.net](https://www.animeschedule.net) API v3, resolves each anime's [AniList](https://anilist.co) ID and duration, and stores clean, minimal JSON files inside a single `data/` folder using GitHub Actions.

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
          "duration": 24,
          "airingAt": 1798985760
        },
        {
          "episode": 1182,
          "duration": 24,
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
          "duration": 24,
          "airingAt": 1798985760
        }
      ],
      "sub": [
        {
          "episode": 1181,
          "duration": 24,
          "airingAt": 1798985760
        }
      ],
      "dub": [
        {
          "episode": 1165,
          "duration": 24,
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

## GitHub Actions Workflows

Three separate workflows run every 4 hours (and can also be triggered manually):

- `.github/workflows/update-raw.yaml` — Runs `pnpm run update-raw` and commits `data/raw.json`, `data/all.json`, and `data/last-updated.json`.
- `.github/workflows/update-sub.yaml` — Runs `pnpm run update-sub` and commits `data/sub.json`, `data/all.json`, and `data/last-updated.json`.
- `.github/workflows/update-dub.yaml` — Runs `pnpm run update-dub` and commits `data/dub.json`, `data/all.json`, `data/last-updated.json`, and `custom/custom-dubs.json`.

### Required Secrets

- `ANIMESCHEDULE_TOKEN` (required) — Bearer token from AnimeSchedule.net API settings.
- `ANILIST_TOKEN` (optional) — AniList token if you want authenticated requests.

## Commands

```bash
pnpm run update-raw   # Fetch raw schedule and rebuild data/all.json
pnpm run update-sub   # Fetch sub schedule and rebuild data/all.json
pnpm run update-dub   # Fetch dub schedule and rebuild data/all.json
pnpm run rebuild-all  # Rebuild data/all.json from existing raw/sub/dub files
```

## License

This project is licensed under the GPL-3.0 License. See [LICENSE](LICENSE) for details.

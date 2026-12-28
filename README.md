# AnimeSchedules

An automated anime airing schedule JSON dataset maintained by **SIMPLYAKIB**, saved to `data/all.json`, `data/sub.json`, and `data/dub.json`.

## Sources

1. [AniList](https://anilist.co)
2. [AnimeSchedule.net](https://www.animeschedule.net)
3. [SIMPLYAKIB/AnimeMappings](https://github.com/SIMPLYAKIB/AnimeMappings)

## What It Gives You

- `AniListId`, `MyAnimeListId`
- `Sub`, `Dub`
- `Episode`, `AiringAt`

## How to Use

```js
const Res = await fetch('https://raw.githubusercontent.com/SIMPLYAKIB/AnimeSchedules/main/data/all.json')
const Schedules = await Res.json()

const Entries = Schedules.filter(Item => !('LastUpdated' in Item))
const Show = Entries.find(Item => Item.AniListId === 152677)
console.log(Show)
```

## Examples

### 1. All

```json
{
  "AniListId": 152677,
  "MyAnimeListId": 52480,
  "Sub": [
    { "Episode": 13, "AiringAt": 1798633800 }
  ],
  "Dub": [
    { "Episode": 10, "AiringAt": 1798637400 },
    { "Episode": 11, "AiringAt": 1799242200 }
  ]
}
```

### 2. Sub (3 months ahead)

```json
{
  "AniListId": 113947,
  "MyAnimeListId": 40855,
  "Sub": [
    { "Episode": 7, "AiringAt": 1804172400 }
  ]
}
```

### 3. Dub (4 weeks ahead)

```json
{
  "AniListId": 21,
  "MyAnimeListId": 21,
  "Dub": [
    { "Episode": 1166, "AiringAt": 1798563600 },
    { "Episode": 1167, "AiringAt": 1799168400 },
    { "Episode": 1168, "AiringAt": 1799773200 }
  ]
}
```

## How to Make Your Own

1. Fork `SIMPLYAKIB/AnimeSchedules` to your GitHub account (keep `LICENSE` and credit **SIMPLYAKIB**).
2. Generate an API token in your [AnimeSchedule.net](https://www.animeschedule.net) account under **Settings → API**.
3. In your repo go to **Settings → Secrets and variables → Actions** and add:
   - `ANIMESCHEDULE_TOKEN`
4. Create a fine-grained GitHub token with **Actions: Read and write** on your fork.
5. Set up a `POST` cron job (for example on [cron-job.org](https://cron-job.org)) every 4 hours:

```text
https://api.github.com/repos/YOUR_USERNAME/YOUR_REPO/actions/workflows/update-schedules.yaml/dispatches
```

**Headers:**

| Key | Value |
| --- | --- |
| `Accept` | `application/vnd.github+json` |
| `Authorization` | `Bearer YOUR_GITHUB_TOKEN` |
| `Content-Type` | `application/json` |
| `X-GitHub-Api-Version` | `2022-11-28` |
| `User-Agent` | `cron-job-org` |

**Body:**

```json
{"ref":"main"}
```

6. Or run it locally:

```bash
pnpm install
ANIMESCHEDULE_TOKEN=your_token pnpm run update-schedules
```

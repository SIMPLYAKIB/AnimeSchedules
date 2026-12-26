# AnimeSchedules

> [!WARNING]
> # 🚧 UNDER MAINTENANCE 🚧
> **This repository is currently under maintenance.** Some features, files, or APIs may be temporarily broken or unavailable. Please check back later.

![Maintenance](https://img.shields.io/badge/Status-Under%20Maintenance-orange?style=for-the-badge&logo=github)


A clean, lightweight anime airing schedule JSON dataset created and maintained by **SIMPLYAKIB**.

It provides **sub** (using AnimeSchedule's accurate Japanese broadcast/raw airing schedule) and **dub** (English dubbed) episode schedules fetched from [AnimeSchedule.net](https://www.animeschedule.net) API v3 and mapped to [AniList](https://anilist.co) IDs.

## What We Provide (`data/`)

- **`data/all.json`** — Combined schedules with `sub` and `dub` fields (`null` when unavailable) merged by AniList `id`.
- **`data/sub.json`** — Sub schedules (sourced from AnimeSchedule's raw broadcast timetable) only.
- **`data/dub.json`** — English dubbed (dub) schedules only.

Every file is checked automatically via an external scheduler triggering GitHub Actions (`workflow_dispatch`), fetching **4 weeks (1 month)** ahead from AnimeSchedule and predicting remaining upcoming episodes for tracked shows. A file is only replaced (with a fresh `{ "lastUpdated": <unix_seconds> }` entry at the end) when it is empty or when its schedule data actually changes—unchanged files keep their existing data and `lastUpdated` timestamp.

---

## How to Use

You can fetch the JSON files directly from GitHub Raw URLs:

```text
https://raw.githubusercontent.com/SIMPLYAKIB/AnimeSchedules/main/data/all.json
https://raw.githubusercontent.com/SIMPLYAKIB/AnimeSchedules/main/data/sub.json
https://raw.githubusercontent.com/SIMPLYAKIB/AnimeSchedules/main/data/dub.json
```

### Quick JavaScript Example

```js
const res = await fetch('https://raw.githubusercontent.com/SIMPLYAKIB/AnimeSchedules/main/data/sub.json')
const schedules = await res.json()
console.log(schedules[0])
```

### JSON Format

Each file is an array sorted by AniList `id`, containing only `id` and a `schedule` object with episode lists (`episode` and `airingAt` in Unix seconds). Delayed episodes include `"delayed": true`; indefinitely delayed episodes omit `airingAt` and include `"delayedIndefinitely": true`.

**Single-type file example (`data/sub.json`):**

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

**Combined file example (`data/all.json`):**

```json
[
  {
    "id": 21,
    "schedule": {
      "sub": null,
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

---

## How to Set Up Your Own Copy

Want to run your own copy? Follow these steps:

### 1. Fork or Copy This Repository
Fork `SIMPLYAKIB/AnimeSchedules` to your GitHub account. You **must** keep the `LICENSE` file (GPL-3.0) and give credit to **SIMPLYAKIB** (see [License & Rules](#license--rules) below).

### 2. Add Your API Secret
1. Create an account on [AnimeSchedule.net](https://www.animeschedule.net) and generate an API secret token in your account **Settings → API**.
2. In your GitHub repo, go to **Settings → Secrets and variables → Actions → New repository secret**.
3. Add:
   - **`ANIMESCHEDULE_TOKEN`** *(required)* — Paste **only** your AnimeSchedule API secret (token), not the ID.

### 3. Set Up an External Schedule (e.g., Every 4 Hours)
This workflow does **not** use GitHub's built-in `cron` schedule — it only uses `workflow_dispatch`, so you can trigger it reliably from an external cron service like **[cron-job.org](https://cron-job.org)** (free).

#### a. Create a GitHub Token
1. Go to **GitHub → Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**.
2. Select **Only select repositories** → pick your forked repository.
3. Under **Repository permissions**, set **Actions** to **Read and write** *(leave everything else as No access)*.
4. Generate and copy the token (starts with `github_pat_...`).

#### b. Create the Cron Job on cron-job.org
1. Log in to [cron-job.org](https://cron-job.org) and click **Create cronjob**.
2. **Common** tab:
   - **Title:** `Update AnimeSchedules`
   - **URL:**
     ```text
     https://api.github.com/repos/YOUR_USERNAME/YOUR_REPO/actions/workflows/update-schedules.yaml/dispatches
     ```
     *(Replace `YOUR_USERNAME` and `YOUR_REPO` with your own.)*
   - **Execution schedule:** Pick **every 4 hours** *(recommended)*, or your desired interval (such as every 1 hour, 6 hours, or once a day).
3. **Advanced** tab:
   - **Request method:** `POST`
   - **Headers** (exact spelling, one value per line):

     | Key | Value |
     |---|---|
     | `Accept` | `application/vnd.github+json` |
     | `Authorization` | `Bearer YOUR_GITHUB_TOKEN` |
     | `Content-Type` | `application/json` |
     | `X-GitHub-Api-Version` | `2022-11-28` |
     | `User-Agent` | `cron-job-org` |

     *(Keep `Bearer`, one single space, and your token on the same line — no quotes, no new line.)*
   - **Request body:**
     ```json
     {"ref":"main"}
     ```
     *(Change `main` if your default branch has a different name.)*
4. Click **TEST RUN** — a **`204 No Content`** response means it triggered your workflow successfully.
5. Click **CREATE**.

### 4. Local Commands (Optional)

```bash
pnpm install
pnpm run update-all   # Fetch sub (from raw timetable) and dub and rebuild data/all.json
pnpm run update-sub   # Fetch sub schedule only (from raw timetable) and rebuild data/all.json
pnpm run update-dub   # Fetch dub schedule only and rebuild data/all.json
pnpm run rebuild-all  # Rebuild data/all.json from existing sub/dub files
```

### Smart Rate Limiting
The script uses `Bottleneck` to stay safely under 120 requests/minute, respects `Retry-After` and `X-RateLimit-Reset` headers with exponential backoff on HTTP `429`/`5xx` errors, and caches anime route details across `sub` and `dub` within each run.

---

## Credits

- **Creator & Maintainer:** **SIMPLYAKIB**
- **Data Sources:** [AnimeSchedule.net](https://www.animeschedule.net) API v3 and [AniList](https://anilist.co)

---

## License & Rules

This project is licensed under the **GNU General Public License v3.0 (GPL-3.0)**. See [LICENSE](LICENSE) for the full text.

If you fork, copy, modify, or use this project for your own repository or app, you **must** follow these rules:

- **Keep the same license (GPL-3.0):** You cannot remove the `LICENSE` file or switch the project (or modified versions of it) to a different/closed license.
- **Give credit:** Keep credit to **SIMPLYAKIB** and preserve the original copyright and license notices.
- **Share source code (Copyleft):** If you distribute or publish a modified version, you must make its complete source code publicly available under GPL-3.0.
- **State your changes:** Clearly note what changes you made compared to the original version.
- **No warranty:** This software is provided "as is", without any warranty or liability.

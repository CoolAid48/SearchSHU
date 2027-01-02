# Hosting SearchSHU

Use one machine with local persistent storage. The web process reads SQLite and serves the UI. A separate worker uses a browser to import Banner data, refresh seats and verify backups. Neither service needs a student account. Check university guidance on automated access and redistribution before a public rollout.

## Local setup

Use Node.js 24 and run `npm ci` followed by `npm run build`. The server reads `data/searchshu.sqlite`. Choose one way to populate it.

- **Existing data.** Before starting the server, run `node dist/database/restore.js /path/to/backup.sqlite` in a checkout with an empty data directory. Use a standalone copy from `npm run db:backup`. The restore checks integrity and refuses to overwrite a database.
- **First sample.** With Chrome installed, run `npm run import:banner -- --terms` to see recent terms. For example, `npm run import:banner -- --listings 202710 CSAS` loads Spring 2027 Computer Science listings. Run `npm run import:banner -- --levels 202710` to populate academic levels for the term. Substitute a currently listed term if needed. See `npm run import:banner -- --help` for other options.

Run `npm start` and `npm run worker` in separate terminals. The worker fills missing details, checks seats for active terms every two hours and verifies daily backups. Keep one worker per database. Stop it before running manual imports. Use `npm run db:progress` or [Status](http://127.0.0.1:3000/status) to check progress.

## Moving an unfinished import

You can serve search results while the worker finishes section details. Each completed section is saved to SQLite. The worker rebuilds its queue from the missing rows on startup and refreshes active seats when due. The server sees new commits on subsequent requests. A reload picks up the latest data.

For the final handoff, pause the local worker with an empty `data/pause-import` file and wait for **Paused**. Leave the local worker stopped or paused while the host imports. Follow the backup and restore procedure below. The restore clears the old worker lease and temporary retry timers, so a failed section may be retried immediately. Honor any outstanding Banner cooldown before starting the hosted worker. Compare the section totals and missing detail counts on both machines, then verify that the hosted count progresses. Adding a brand-new term or subject still requires a listing import.

## First deployment with Docker Compose

1. On the existing installation, stop further imports before switching hosts. Run `npm run db:backup` and transfer the verified standalone file to the host. Leave the live database and WAL files together on the original machine. Do not run two importers against Banner during a cutover.
2. On the host, copy `.env.example` to `.env` if you want to override the defaults. Use Docker Compose v2. The example below assumes a Linux host, a fresh Compose project and a backup readable by the container's `node` user.
3. Run the following from the repository root. Substitute the absolute path to the backup. Restore **before** starting the web server, since the server initializes an empty database on first start.

```sh
docker compose config --quiet
docker compose build
docker compose run --rm --no-deps -v /absolute/path/to/backup.sqlite:/seed.sqlite:ro web node dist/database/restore.js /seed.sqlite
docker compose up -d --wait
curl -fsS http://127.0.0.1:3000/healthz
docker compose logs --tail 50 worker
```

4. Visit [the monitor](http://127.0.0.1:3000/status). Compare semester and section counts with the original host. Confirm the heartbeat, next seat check and verified backup. Check a known course at [SearchSHU](http://127.0.0.1:3000). An empty database passes the web health check and has no import queue.
5. For a public site, terminate HTTPS at a reverse proxy on the host and forward to the loopback port. Keep the port private. Configure the proxy to replace incoming `X-Real-IP` with the client address before enabling `TRUST_PROXY`. Exclude query strings from proxy logs. Decide whether to restrict `/status` and `/api/status` at the proxy. Both are read-only and otherwise public.

The containers run as a non-root user. The database lives in the `courses` volume, automatic backups in `backups`. Both persist across container replacements. Compose uses `restart: unless-stopped`. A failed health check alone does not trigger a restart. Review errors and restart the affected process after resolving them. Never use `down -v` on a deployment with data.

## Configuration

| Setting | Default | Purpose |
| --- | --- | --- |
| SEARCHSHU_BIND | 127.0.0.1 | Compose host address |
| PORT | 3000 | Host port, also used by native Node |
| TRUST_PROXY | false | Use the proxy's validated X-Real-IP for rate limits |
| API_LIMIT_PER_MINUTE | 180 | Per-client limit for API requests per web process |
| SEAT_REFRESH_MINUTES | 120 | Target interval for active terms, 15 to 10,080 minutes |
| STALE_SEAT_MINUTES | 240 | Age at which the site warns students about old seat counts |

For native Node 24, set environment variables in the shell or process manager. The native server binds `HOST` (default `127.0.0.1`). `SEARCHSHU_DATA_DIR` defaults to the project's `data` directory and `SEARCHSHU_BACKUP_DIR` to its `backups` subdirectory. Use the same data directory for both processes. The worker uses `BANNER_BROWSER=chrome` locally and `chromium` in Docker. Native stale age defaults to twice the refresh interval. In Compose, adjust both settings together.

## Operations and recovery

- Check `GET /healthz` for web and database availability. Check `GET /api/status` separately for `worker.running`, `worker.retryAt`, `worker.review`, `worker.lastBackup` and each term's `oldestSeatCheck`. Timestamps in the worker state use epoch milliseconds. A null seat timestamp is normal for archived terms.
- Web request logs include route, response status and elapsed time. They omit queries and client addresses. Worker events include job starts, checkpoints, completions and alerts alongside browser progress. Compose rotates logs. The dashboard shows recent failures. External notifications require a monitoring service.
- Use `docker compose stop worker` before manual imports. To update a changed subject, run `docker compose run --rm --no-deps worker node dist/scraper/import.js 202710 CSAS` with the affected identifiers. Refresh academic levels for the term if offerings changed, then run `docker compose up -d worker`.
- Run `docker compose exec worker node dist/database/cli.js backup` for a manual backup. Copy the reported file out with `docker compose cp worker:/app/backups/FILENAME.sqlite ./FILENAME.sqlite`. Store a copy off-host. Rotation applies only to automatic copies.
- For a recovery drill, use the first deployment commands with a new Compose project name (`docker compose -p searchshu-restore`) and an unused host port. Start only `web` for validation so the drill makes no Banner requests. Compare `/api/status` and known courses before cutover. The restore command refuses an existing database or sidecar files. Keep the previous volumes intact for rollback.
- Before an upgrade, export a backup and record the working revision. Rebuild with `docker compose up -d --build --wait`. If the database schema changes, restore the pre-upgrade backup into fresh volumes with the earlier revision when rolling back.

## Release checks

Run `npm ci`, `npm audit --audit-level=high` and `npm test`. Tests use fixtures and temporary databases. GitHub Actions also validates Compose, builds both images, checks both services with an empty database and opens Chromium without sending any Banner requests.

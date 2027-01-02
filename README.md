# Tennis Court Availability

## Website

The creator is [Lukas Saulis](https://www.instagram.com/lukas.saulis/) — a finance bro and high-level tennis player based in London. If you're playing ITF tournaments in Europe or looking for a hitting partner in London, reach out on Instagram.

This website helps you find and book available tennis courts across 98 venues in London. It combines provider scans and synchronised OpenActive data in a filterable availability grid.

## Stack

- **React + Vite** — frontend UI
- **Hono** — API routing
- **Cloudflare Workers** — serverless backend that collects and aggregates court availability

## Tower Hamlets

The seven Tower Hamlets venues use [Courtside Hubs CIC Sessions and Facilities](https://api.premiertennis.co.uk/openactive), licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The Worker filters the directory to tennis courts, excludes padel, converts times to London time and groups available courts by venue and start time. Booking links still open the provider's website. The integration never books a court.

Deploy through the existing production branch, or run `npm run build` followed by `npm run deploy` from an authenticated checkout. Keep both migrations in `wrangler.json`. Migration `v2` adds the SQLite-backed `COURTSIDE` binding alongside the existing weather cache. No Courtside API key or separate database setup is required.

The three-minute cron arms one `CourtsideCache` Durable Object named `tower-hamlets`. Its alarm starts the first import and then runs at 55 seconds past each interval boundary. Set `COURTSIDE_INTERVAL_MINUTES` to a positive whole number in `wrangler.json` to change the interval. The cron is a watchdog and leaves the alarm deadline intact. The existing half-hour weather schedule is independent.

For local development, use `npm run dev`. Vite starts the scheduler automatically. The local database is separate from production. On first use, wait for `Courtside sync completed` in the terminal and refresh the dashboard.

For standalone Wrangler, build the client with `npm run build`, then run `npx wrangler dev --config wrangler.json --test-scheduled`. Open `http://127.0.0.1:8787/__scheduled?cron=*/3+*+*+*+*` once to start the Courtside alarm. The explicit config enables the scheduling middleware. With the generated Vite configuration, the standard `/cdn-cgi/handler/scheduled` URL can return HTTP 500 without starting the import.

The initial import can take several minutes. Each page commits staged changes in `pending` and its exact next URL in the object's `sync` record together. Subsequent runs follow both saved cursors. Only after both feeds have reached an empty page with an unchanged cursor does the Worker publish `slots`, mappings and the last successful timestamp together. Interrupted runs resume at their checkpoints. Until the first publication the grid has no confirmed Tower Hamlets data. Later failures preserve the previous snapshot, with expired slots excluded. The Worker honours Retry-After and backs off on errors.

For exceptional recovery, change `COURTSIDE_RESYNC` to a new unique string and redeploy. Leave that value in place. Changing it again requests another full import. A rejected cursor can trigger one automatic rebuild. A newly added court can trigger a slot feed rebuild to include earlier records for that court.

Check Worker logs for `Courtside sync completed`. To inspect the stored data, use `/api/debug-scrape?venue=st_johns_park&date=YYYY-MM-DD` with a London date. The response includes the last successful sync time in Unix milliseconds, court numbers, start and end times, availability and base GBP prices. Both the regular and manual dashboard refresh read the latest published data without contacting Courtside. Set Test to No to use your own venue selection.

## Calendar and weather

The calendar always shows today through seven days ahead, from 08:00 to 22:00 inclusive in London. The time column follows today's sunrise and sunset. Weather remains visible outside the selected court scan window. Test mode is on by default and scans only St Johns Park two days ahead from 10:00 to 20:00. With Test off, the default filters select all Tower Hamlets venues. Working mode scans weekdays from 18:00 and the full weekend.

The number in a cell counts venues with a confirmed opening. For Tower Hamlets, only parks listing that start time count towards “Booked”. This lets evening slots show as booked even when some parks have already closed. Unlisted starts and incomplete results show weather only unless a venue confirms an opening.

All venues share a single forecast, including sunrise and sunset. Set `WEATHER_COORDINATES` to a comma-separated latitude and longitude in decimal degrees. For local development, add a line such as `WEATHER_COORDINATES="51.5074,-0.1278"` to the git-ignored `.dev.vars` file in the project root. For deployment, set the same name as a [Cloudflare Worker secret](https://developers.cloudflare.com/workers/configuration/secrets/). The Worker sends the coordinates to Open-Meteo and excludes them from the browser response. Missing or invalid coordinates leave readings blank (—).

The Worker fetches 14 days of [Open-Meteo forecasts](https://open-meteo.com/en/docs) in one request and stores the result in the `WeatherCache` Durable Object. `wrangler.json` includes the SQLite migration, binding and Cron Trigger for minutes 00 and 30. Deploy the Worker with this configuration to enable background refreshes. Locally, `npm run dev` and `npm run preview` invoke the scheduled handler on startup and every half hour.

On startup the weather cache checks the saved query and the time of the last attempt. It refreshes immediately if the location or hourly fields changed or a scheduled interval was missed. Cron normally updates the cache on each half hour. A Durable Object alarm runs 30 seconds later if Cron missed its turn. In standalone `wrangler dev`, the first weather request starts this alarm and it keeps running while the server is up. Both triggers share one refresh per half-hour interval.

The browser reads `/api/weather` at startup and checks for new snapshots a minute after each scheduled refresh. Filters and court refreshes use the snapshot already in memory. A failed update silently retains timestamped readings. Missing values appear as dashes.

The weather row shows feels-like temperature (°C), precipitation probability (%), mean precipitation rate (mm/h) and wind speed at 10 metres (km/h). Each slot uses the London hour in which it starts. For example, a 10:30 start uses the temperature and wind at 10:00 and the precipitation readings stamped 11:00, which cover 10:00–11:00. The accumulation in millimetres over one hour gives the mean rate in mm/h. Unix timestamps are converted to `Europe/London` to account for daylight saving. Colours use the original readings before rounding.

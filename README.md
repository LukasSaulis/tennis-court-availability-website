# Tennis Court Availability

## Website

The creator is [Lukas Saulis](https://www.instagram.com/lukas.saulis/) — a finance bro and high-level tennis player based in London. If you're playing ITF tournaments in Europe or looking for a hitting partner in London, reach out on Instagram.

This is a website that helps you find and book available tennis courts across 98 venues in London. It scrapes ClubSpark booking pages in real time and displays the results in a filterable availability grid.

## Stack

- **React + Vite** — frontend UI
- **Hono** — API routing
- **Cloudflare Workers** — serverless backend that scrapes and aggregates ClubSpark availability

## Calendar and weather

The calendar always shows today through seven days ahead, from 08:00 to 22:00 inclusive in London. The time column follows today's sunrise and sunset. Weather remains visible outside the selected court scan window. Test mode scans Barley Lane two days ahead from 10:00 to 20:00. Working mode scans weekdays from 18:00 and the full weekend. A venue must explicitly confirm that all its courts are booked for a slot to count as booked. A missing time, a restricted session or a failed scan leaves availability unknown unless another venue has an opening.

All venues share a single forecast, including sunrise and sunset. Set `WEATHER_COORDINATES` to a comma-separated latitude and longitude in decimal degrees. For local development, add a line such as `WEATHER_COORDINATES="51.5074,-0.1278"` to the git-ignored `.dev.vars` file in the project root. For deployment, set the same name as a [Cloudflare Worker secret](https://developers.cloudflare.com/workers/configuration/secrets/). The Worker sends the coordinates to Open-Meteo and excludes them from the browser response. Missing or invalid coordinates leave readings blank (—).

The Worker fetches 14 days of [Open-Meteo forecasts](https://open-meteo.com/en/docs) in one request and stores the result in the `WeatherCache` Durable Object. `wrangler.json` includes the SQLite migration, binding and Cron Trigger for minutes 00 and 30. Deploy the Worker with this configuration to enable background refreshes. Locally, `npm run dev` and `npm run preview` invoke the scheduled handler on startup and every half hour.

On startup the weather cache checks the saved query and the time of the last attempt. It refreshes immediately if the location or hourly fields changed or a scheduled interval was missed. Cron normally updates the cache on each half hour. A Durable Object alarm runs 30 seconds later if Cron missed its turn. In standalone `wrangler dev`, the first weather request starts this alarm and it keeps running while the server is up. Both triggers share one refresh per half-hour interval.

The browser reads `/api/weather` at startup and checks for new snapshots a minute after each scheduled refresh. Filters and court refreshes use the snapshot already in memory. A failed update silently retains timestamped readings. Missing values appear as dashes.

The weather row shows feels-like temperature (°C), precipitation probability (%), mean precipitation rate (mm/h) and wind speed at 10 metres (km/h). Each slot uses the London hour in which it starts. For example, a 10:30 start uses the temperature and wind at 10:00 and the precipitation readings stamped 11:00, which cover 10:00–11:00. The accumulation in millimetres over one hour gives the mean rate in mm/h. Unix timestamps are converted to `Europe/London` to account for daylight saving. Colours use the original readings before rounding.

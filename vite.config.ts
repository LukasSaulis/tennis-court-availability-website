import { defineConfig, type ViteDevServer, type PreviewServer } from "vite";
import react from "@vitejs/plugin-react";
import { cloudflare } from "@cloudflare/vite-plugin";
import { WEATHER_INTERVAL } from "./src/weather";

// Miniflare exposes the scheduled handler but does not run Cloudflare cron locally.
function localWeatherSchedule(server: ViteDevServer | PreviewServer) {
	const http = server.httpServer;
	if (!http) return;
	let timer: ReturnType<typeof setTimeout>;
	const run = async () => {
		timer = setTimeout(run, WEATHER_INTERVAL - Date.now() % WEATHER_INTERVAL);
		const origin = server.resolvedUrls?.local[0];
		if (!origin) return;
		try {
			const result = await fetch(new URL("/cdn-cgi/handler/scheduled", origin), {
				signal: AbortSignal.timeout(25_000),
			});
			if (!result.ok) throw new Error(`HTTP ${result.status}`);
		} catch (error) {
			console.warn("Local weather schedule failed", error);
		}
	};
	http.once("listening", () => { timer = setTimeout(run, 0); });
	http.once("close", () => clearTimeout(timer));
}

export default defineConfig({
	plugins: [react(), cloudflare(), {
		name: "local-weather-schedule",
		apply: "serve",
		configureServer: localWeatherSchedule,
		configurePreviewServer: localWeatherSchedule,
	}],
});

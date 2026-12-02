import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import path from "path";
import { buildDevServerSettings, createProxyOptions } from "./dev-config/devServerSettings.ts";

// https://vitejs.dev/config/
// The dev-server settings (extra allowed hosts, the API proxy target and the stream rules of the proxy) come from
// dev-config/devServerSettings.ts, which holds all the rules and the tests. This file only wires them.
export default defineConfig(({ mode }) => {
  const settings = buildDevServerSettings(loadEnv(mode, process.cwd(), "VITE_"));
  // One plain line per ignored variable; the messages never hold the value.
  for (const message of settings.messages) console.warn(`[vite.config] ${message}`);

  return {
    plugins: [react()],
    resolve: {
      alias: {
        "@": path.resolve(__dirname, "./src"),
      },
    },
    server: {
      port: 5173,
      host: true,
      allowedHosts: settings.allowedHosts,
      proxy: {
        "/api": createProxyOptions(settings),
      },
    },
  };
});

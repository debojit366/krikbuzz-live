import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";
import { VitePWA } from "vite-plugin-pwa";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  const port = process.env.PORT ?? env.PORT ?? 3000;
  return {
    plugins: [react(), VitePWA({
      strategies: "injectManifest",
      srcDir: "web",
      filename: "sw.ts",
      registerType: "autoUpdate",
      injectManifest: { globPatterns: ["**/*.{html,js,css,png,jpg,webmanifest}"] },
      manifest: {
        name: "Krikbuzz Live",
        short_name: "Krikbuzz",
        description: "Live cricket match centre",
        start_url: "/",
        display: "standalone",
        theme_color: "#111714",
        background_color: "#f3f5ef",
        icons: [
          { src: "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
          { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any maskable" },
        ],
      },
    })],
    server: {
      proxy: {
        "/api": `http://127.0.0.1:${port}`,
        "/ws": { target: `ws://127.0.0.1:${port}`, ws: true },
      },
    },
  };
});

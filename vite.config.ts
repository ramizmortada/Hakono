import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import fs from "node:fs";
import path from "node:path";
// @ts-expect-error type error without @types/node package
import process from "node:process";
const host = process.env.TAURI_DEV_HOST;

function readAppName(): string {
  try {
    const confPath = path.resolve(import.meta.dirname, "./src-tauri/tauri.conf.json");
    const conf = JSON.parse(fs.readFileSync(confPath, "utf8")) as { productName?: string };
    return conf.productName?.trim() || "Hakono";
  } catch {
    return "Hakono";
  }
}

const appName = readAppName();

// https://vite.dev/config/
export default defineConfig(() => ({
  plugins: [
    react(),
    tailwindcss(),
    {
      name: "inject-app-name",
      transformIndexHtml(html: string) {
        return html.replace(/%APP_NAME%/g, appName);
      },
    },
  ],
  define: {
    __APP_NAME__: JSON.stringify(appName),
  },
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "./src"),
    },
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id: string) {
          if (id.includes("node_modules/react/") || id.includes("node_modules/react-dom/")) {
            return "react";
          }
          if (id.includes("node_modules/@tanstack/react-query")) {
            return "query";
          }
          if (id.includes("node_modules/lucide-react") || id.includes("node_modules/cmdk")) {
            return "ui";
          }
        },
      },
    },
  },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 5173,
    strictPort: true,
    host: host || "127.0.0.1",
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 5174,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },
}));

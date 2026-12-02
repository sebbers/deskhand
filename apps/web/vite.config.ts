import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const api = "http://localhost:8280";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5290,
    strictPort: true,
    proxy: {
      "/api": { target: api, changeOrigin: false },
      "/mcp": { target: api, changeOrigin: false },
    },
  },
  build: { outDir: "dist", sourcemap: true },
});

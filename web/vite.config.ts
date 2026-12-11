// The site is static: `vite build` writes it where the package carries it, app/components/web, and the
// front serves it from there. In development the front forwards the pages to `vite` (see scripts/dev.sh),
// so the browser sees one origin and signing in works as on a device.
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  build: {
    outDir: "../app/components/web",
    emptyOutDir: true,
    assetsInlineLimit: 0,
  },
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
  },
});

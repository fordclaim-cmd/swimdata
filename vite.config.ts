import { defineConfig } from "vite";
import react from "@vitejs/plugin-react-swc";
import path from "path";

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => ({
  server: {
    host: "::",
    port: 8080,
    hmr: {
      overlay: false,
    },
  },
  plugins: [react()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  build: {
    target: "es2020",
    rollupOptions: {
      // NOTE: only truly-unresolvable native-only packages may be external.
      // "@capacitor/filesystem" was wrongly listed here once — Rollup emitted
      // literal `import "@capacitor/filesystem"` statements into every chunk,
      // which browsers cannot resolve → blank white screen in production
      // (dev mode ignores `external`, which masked it). It is installed and
      // must stay bundled. The video-editor plugin is NOT installed; it is
      // only reached via runtime-guarded optionalImport() on device.
      external: ["@capgo/capacitor-video-editor"],
      output: {
        manualChunks: {
          // Core vendor libs
          "vendor-react": ["react", "react-dom", "react-router-dom"],
          "vendor-supabase": ["@supabase/supabase-js"],
          "vendor-query": ["@tanstack/react-query"],
          // Heavy UI libs
          "vendor-radix": [
            "@radix-ui/react-dialog",
            "@radix-ui/react-dropdown-menu",
            "@radix-ui/react-popover",
            "@radix-ui/react-select",
            "@radix-ui/react-tabs",
            "@radix-ui/react-tooltip",
          ],
          // Charts (only needed on Reports page)
          "vendor-recharts": ["recharts"],
          // Date utilities
          "vendor-date": ["date-fns"],
          // DnD (only needed on Leads/Route pages)
          "vendor-dnd": ["@dnd-kit/core", "@dnd-kit/sortable", "@dnd-kit/utilities"],
          // Maps (only needed on Schedule/Route pages)  
          "vendor-maps": ["@react-google-maps/api"],
        },
      },
    },
  },
}));

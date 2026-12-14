import { defineConfig } from "vite";
import path from "node:path";

export default defineConfig({
  base: "./",
  clearScreen: false,
  build: {
    outDir: path.resolve(__dirname, "wallpaper"),
    emptyOutDir: false,
    cssCodeSplit: false,
    assetsInlineLimit: 0,
    sourcemap: false,
    minify: "esbuild",
    rollupOptions: {
      input: path.resolve(__dirname, "wallpaper-src/main.ts"),
      output: {
        format: "iife",
        name: "SynapseWallpaper",
        inlineDynamicImports: true,
        entryFileNames: "wallpaper.bundle.js",
        assetFileNames: (assetInfo) => {
          if (assetInfo.name && assetInfo.name.endsWith(".css")) {
            return "style.css";
          }
          return "[name][extname]";
        },
      },
    },
  },
});

import path from "path"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"

/** The web page (site/). Its pictures and sounds are not in the source: they lie beside the page on the branch gh-pages,
 *  and SITE_FILES names a folder that holds them as media/. */
export default defineConfig({
  root: path.resolve(import.meta.dirname, "site"),
  base: "./",
  publicDir: process.env.SITE_FILES ?? false,
  plugins: [react()],
  server: { fs: { allow: [import.meta.dirname] }, port: 5191 },
  build: { outDir: path.resolve(import.meta.dirname, "dist-site"), emptyOutDir: true, assetsInlineLimit: 0 },
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
})

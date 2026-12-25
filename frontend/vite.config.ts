import path from "path"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // small files go into the stylesheet as data:, which the program's policy refuses for a font
  build: { assetsInlineLimit: (file) => (file.endsWith(".woff2") ? false : undefined) },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
})
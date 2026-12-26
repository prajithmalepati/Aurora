import path from "path"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defaultClientConditions, defineConfig } from "vite"

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // small files go into the stylesheet as data:, which the program's policy refuses for a font
  build: { assetsInlineLimit: (file) => (file.endsWith(".woff2") ? false : undefined) },
  resolve: {
    // without it the 15 MB of ONNX Runtime's WebAssembly are built into the window; they come with the model's files
    conditions: ["onnxruntime-web-use-extern-wasm", ...defaultClientConditions],
    alias: {
      "@": path.resolve(import.meta.dirname, "./src"),
    },
  },
})
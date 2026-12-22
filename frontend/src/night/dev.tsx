/* Dev page for the night field parts: `npm run dev`, then /night-dev.html. Not an input of `npm run build`. */
import { createRoot } from "react-dom/client"
import "@fontsource-variable/inter/opsz.css"
import { DevPage } from "./DevPage"
import "./dev.css"

createRoot(document.getElementById("root")!).render(<DevPage />)

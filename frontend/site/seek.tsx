/* The app's own seek bar, put on the page. */
import { createRoot } from "react-dom/client"
import { SeekString, type SeekStringProps } from "@/night/SeekString"

export function seekBar(place: Element): (props: SeekStringProps) => void {
  const root = createRoot(place)
  return (props) => root.render(<SeekString {...props} />)
}

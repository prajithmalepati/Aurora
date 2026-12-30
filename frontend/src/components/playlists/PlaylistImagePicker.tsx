import { useRef } from "react"
import { ImagePlus } from "lucide-react"
import { playlistThumbnail } from "@/lib/playlistImage"
import { CoverImage } from "@/components/ui/CoverImage"

interface PlaylistImagePickerProps {
  name: string
  imageDataUrl: string | null
  onImageChange: (dataUrl: string | null) => void
}

export function PlaylistImagePicker({ name, imageDataUrl, onImageChange }: PlaylistImagePickerProps) {
  const inputRef = useRef<HTMLInputElement>(null)
  // as the side bar draws a playlist without songs; the color comes from the name
  const tile = name.trim() ? playlistThumbnail(name.trim()) : "var(--panel)"

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === "string") {
        onImageChange(reader.result)
      }
    }
    reader.readAsDataURL(file)
    e.target.value = ""
  }

  return (
    <div className="flex items-center gap-3">
      <button
        type="button"
        onClick={() => inputRef.current?.click()}
        className="relative w-16 h-16 rounded-[14px] shadow-[inset_0_0_0_1px_var(--hair)] overflow-hidden group transition-[box-shadow] duration-150 hover:ring-1 hover:ring-[var(--hair-2)]"
      >
        <CoverImage
          src={imageDataUrl}
          alt=""
          className="w-full h-full object-cover"
          fallback={
            <span className="flex w-full h-full items-center justify-center" style={{ background: tile, boxShadow: "inherit" }}>
              {!name.trim() && <ImagePlus className="h-5 w-5 text-[var(--text-3)]" />}
            </span>
          }
        />
        <span className="absolute inset-0 flex items-center justify-center bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity duration-150">
          <ImagePlus className="h-5 w-5 text-white/80" />
        </span>
      </button>
      <div className="flex flex-col gap-1">
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          className="text-[13px] text-[var(--night-lit)] hover:underline text-left"
        >
          Choose a picture
        </button>
        {imageDataUrl && (
          <button
            type="button"
            onClick={() => onImageChange(null)}
            className="text-[13px] text-[var(--text-3)] hover:text-[var(--danger)] text-left transition-colors duration-150"
          >
            Remove
          </button>
        )}
      </div>
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={handleFileChange}
      />
    </div>
  )
}

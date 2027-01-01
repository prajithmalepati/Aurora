/* What a file's sound is made of, and what that says of where the file comes from. */
import { api } from "@/lib/api"
import type { ApiResponse } from "@/types"

export interface Sound {
  verdict: "lossy" | "cut" | "raised" | "whole" | "unclear"
  /** the pitch above which there is next to nothing; none where the sound just fades */
  edge_hz: number | null
  sample_rate: number
  /** bits a lossless file uses, of those it has room for */
  used_bits: number | null
  /** pitches in a column of the picture, the lowest first */
  rows: number
  /** the columns one after another, a byte for each pitch, as Base64 */
  picture: string
}

export const lookAtSound = async (id: number) => (await api.get<ApiResponse<Sound>>(`/songs/${id}/spectrum`)).data

export const kHz = (hz: number) => `${(hz / 1000).toFixed(1).replace(/\.0$/, "")} kHz`

/** Files that end at this pitch, by what LAME and Opus leave out. */
function endsLike(hz: number): string {
  if (hz < 17_300) return "an MP3 of 128 kbps"
  if (hz < 19_100) return "an MP3 of 192 kbps"
  if (hz < 19_800) return "an MP3 of 256 kbps"
  return "an MP3 of 320 kbps or a song from YouTube"
}

/** The answer in a few words, and what it rests on. */
export function soundWords(sound: Sound, format: string, bits?: number | null): { says: string; because: string } {
  const edge = sound.edge_hz === null ? "" : kHz(sound.edge_hz)
  const spare = sound.used_bits && bits && sound.used_bits < bits ? ` It has room for ${bits} bits and uses ${sound.used_bits}.` : ""
  switch (sound.verdict) {
    case "cut":
      return {
        says: "Probably not real lossless",
        because: `The sound stops at ${edge}, as in ${endsLike(sound.edge_hz ?? 0)}. Saving that as ${format} does not bring back what was left out. Some old recordings end like this too.${spare}`,
      }
    case "raised":
      return { says: "A CD in a larger file", because: `Nothing is above ${edge}, where a CD ends. This file has room up to ${kHz(sound.sample_rate / 2)}.${spare}` }
    case "whole":
      return { says: "Looks like real lossless", because: `Nothing is cut off at the top. Only the very best lossy files pass for this.${spare}` }
    case "unclear":
      return { says: "Hard to tell", because: `This song has too little sound in the high pitches, where lossy files show.${spare}` }
    case "lossy":
      return edge
        ? { says: `Goes up to ${edge}`, because: `${format} saves room by leaving out the highest pitches. We hear up to 20 kHz when young, and less with every year.` }
        : { says: "Hardly anything is missing", because: `${format} saves room by leaving sound out. In this song the high pitches are all there.` }
  }
}

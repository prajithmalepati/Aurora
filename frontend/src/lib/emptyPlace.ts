/* What an empty place says: what it is, what to do next, and at most one thing to press. */
import { onAndroid } from "./android"

export type Place =
  | { kind: "search"; query: string }
  | { kind: "folder"; /** songs lie in folders inside it */ inside: boolean }
  | { kind: "unreadable"; what: string }
  | { kind: "offline"; /** the source that does not answer */ name: string }
  | { kind: "yt-dlp"; /** what is wrong with it */ said: string; missing: boolean; /** it refuses to answer for a while */ busy: boolean }
  | { kind: "source-off" | "to-search"; name: string }
  | { kind: "source" | "library" | "recent" | "playlist" | "smart" | "no-folders" | "history" | "albums" | "queue" | "mix" | "query" }

interface Words {
  title: string
  hint?: string
  action?: string
}

const addFolder = "Add a folder"

export function emptyPlace(place: Place): Words {
  switch (place.kind) {
    case "search":
      return { title: `Nothing matches “${place.query.trim()}”.`, hint: "Try fewer letters, or an artist or album.", action: "Clear search" }
    case "source":
      return { title: "No songs from this source.", hint: "Choose another source.", action: "Show all sources" }
    case "library":
      return { title: "No music yet.", hint: "Add a folder and its songs appear here.", action: addFolder }
    case "recent":
      return { title: "Nothing added yet.", hint: "Add a folder and the newest songs appear here.", action: addFolder }
    case "playlist":
      return { title: "This playlist is empty.", hint: "Add a song here, or from the menu of any song.", action: "Add songs" }
    case "smart":
      return { title: "No songs match this rule.", hint: "Change the rule, or add music that fits it.", action: "Edit in Mix" }
    case "folder":
      return place.inside
        ? { title: "No songs directly in this folder.", hint: "They are in the folders inside it.", action: "Show subfolders" }
        : { title: "No songs in this folder.", hint: "Put music in it and it appears here." }
    case "no-folders":
      return { title: "No folders yet.", hint: "Add a music folder and it appears here.", action: addFolder }
    case "history":
      return { title: "Nothing played yet.", hint: "What you play appears here." }
    case "albums":
      return { title: "No albums yet.", hint: "Add a folder and its albums appear here.", action: addFolder }
    case "queue":
      return { title: "The queue is empty.", hint: "Play a song, or add one from its menu." }
    case "mix":
      return { title: "No songs match.", hint: "Remove a filter, or start again.", action: "Show everything" }
    case "query":
      return { title: "No songs match this query.", hint: "Loosen a tag or a condition, or start again.", action: "Clear query" }
    case "to-search":
      return { title: `Search ${place.name} for a song or an artist.` }
    case "offline":
      return { title: `${place.name} cannot be reached.`, hint: "Check your internet connection, or try again in a moment. Your own songs play without it.", action: "Try again" }
    case "source-off":
      return { title: `${place.name} is switched off.`, hint: "Switch it on in Settings, under Connections.", action: "Open Settings" }
    case "yt-dlp":
      return { title: place.said, hint: place.busy ? "Try again in an hour or so." : onAndroid ? "Choose a newer yt-dlp file in Settings, under Connections." : place.missing ? "Install it again, or switch YouTube off in Settings, under Connections." : "Update it the way you installed it, then try again.", action: "Try again" }
    case "unreadable":
      return { title: `Your ${place.what} could not be read.`, hint: "Check that Aurora is still running.", action: "Try again" }
  }
}

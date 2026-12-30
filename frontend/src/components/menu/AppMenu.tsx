/* The one menu of the app. It is drawn where `openMenu` says, keeps the keyboard while it is open, and gives the
   focus back when it closes. */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react"
import { flushSync } from "react-dom"
import { ChevronLeft, ChevronRight } from "lucide-react"
import { onNewSize, usePhone } from "@/lib/phone"
import { useSongStore } from "@/stores/songStore"
import { run } from "./actions"
import { ICONS } from "./icons"
import { headingFor, itemsFor } from "./items"
import { place, step } from "./keys"
import { MenuDialogs } from "./MenuDialogs"
import { MenuHead } from "./MenuHead"
import { sheetDrag } from "./sheetDrag"
import { PlaylistList, TagList } from "./Submenus"
import { closeMenu, useMenu, type OpenMenu } from "@/stores/menuStore"
import type { Item, ItemId } from "@/lib/menuTarget"
import "./menu.css"

/** how long a submenu stays when the pointer crosses to another entry, on its way to it */
const LINGER = 200

const viewport = () => ({ width: window.innerWidth, height: window.innerHeight })

const NAMES: Partial<Record<ItemId, string>> = { playlists: "Add to playlist", tags: "Tags" }

const entries = (menu: Element) => [...menu.querySelectorAll<HTMLElement>("[data-item]")]

/** Move among a menu's entries by arrows, Home, End and letters. */
function move(menu: Element, event: React.KeyboardEvent, letters = true) {
  if (event.ctrlKey || event.metaKey || event.altKey || (!letters && event.key.length === 1)) return
  const list = entries(menu)
  const to = step(event.key, list.indexOf(document.activeElement as HTMLElement), list.map((e) => e.textContent ?? ""))
  if (to === null) return
  event.preventDefault()
  list[to].focus()
  list[to].scrollIntoView({ block: "nearest" })
}

function Menu({ menu }: { menu: OpenMenu }) {
  const root = useRef<HTMLDivElement>(null)
  const side = useRef<HTMLDivElement>(null)
  const triggers = useRef(new Map<ItemId, HTMLButtonElement>())
  const linger = useRef<ReturnType<typeof setTimeout>>(undefined)
  const [sub, setSub] = useState<ItemId | null>(null)
  const { target } = menu
  const groups = itemsFor(target)
  const phone = usePhone()
  const { songs, light } = useMenu((s) => s.look)
  const lit = light ? ({ "--edge": light } as React.CSSProperties) : undefined
  // on a phone the list takes the menu's place
  const under = !!sub && !!phone

  useLayoutEffect(() => {
    const el = root.current!
    const at = place(menu.x, menu.y, { width: el.offsetWidth, height: el.offsetHeight }, viewport())
    el.style.left = `${at.left}px`
    el.style.top = `${at.top}px`
    el.style.transformOrigin = `${at.originX}px ${at.originY}px`
    el.dataset.placed = ""
    ;(menu.keyboard ? entries(el)[0] : el)?.focus({ preventScroll: true })
  }, [menu])

  /** Beside its entry, to the left where the right has no room. Again whenever what is in it changes size. */
  const placeSide = useCallback(() => {
    const el = side.current
    const trigger = sub && triggers.current.get(sub)
    if (!el || !trigger) return
    const main = root.current!
    const row = trigger.getBoundingClientRect()
    const x = main.offsetLeft + main.offsetWidth - 4
    const at = place(x, row.top - 6, { width: el.offsetWidth, height: el.offsetHeight }, viewport(), main.offsetLeft + 4)
    el.style.left = `${at.left}px`
    el.style.top = `${at.top}px`
    el.style.transformOrigin = `${at.originX}px ${at.originY}px`
    el.dataset.placed = ""
  }, [sub])

  useLayoutEffect(() => {
    if (!side.current) return
    placeSide()
    const observer = new ResizeObserver(placeSide)
    observer.observe(side.current)
    // a keyboard on the screen makes the window lower
    window.addEventListener("resize", placeSide)
    return () => {
      observer.disconnect()
      window.removeEventListener("resize", placeSide)
    }
  }, [placeSide])

  useEffect(() => () => clearTimeout(linger.current), [])

  const openSub = (id: ItemId | null) => {
    clearTimeout(linger.current)
    setSub(id)
  }

  const closeSub = () => {
    const trigger = sub && triggers.current.get(sub)
    openSub(null)
    trigger?.focus({ preventScroll: true })
  }

  const hover = (item: Item, button: HTMLButtonElement) => {
    clearTimeout(linger.current)
    if (item.submenu) {
      if (sub !== item.id) setSub(item.id)
      return
    }
    if (!sub) button.focus({ preventScroll: true })
    else {
      linger.current = setTimeout(() => {
        setSub(null)
        button.focus({ preventScroll: true })
      }, LINGER)
    }
  }

  const onKeyDown = (event: React.KeyboardEvent) => {
    // the menu's keys are no shortcuts of the player
    event.stopPropagation()
    const focus = document.activeElement as HTMLElement | null
    const on = focus?.dataset.item as ItemId | undefined
    const tiles = focus?.closest(".app-menu-tiles")
    if (event.key === "Escape" || event.key === "Tab") {
      event.preventDefault()
      closeMenu()
    } else if (event.key === "ArrowRight" && (on === "playlists" || on === "tags")) {
      event.preventDefault()
      if (sub === on) side.current?.querySelector("input")?.focus()
      else openSub(on)
    } else if (tiles && (event.key === "ArrowRight" || event.key === "ArrowLeft")) {
      event.preventDefault()
      const beside = event.key === "ArrowRight" ? focus!.nextElementSibling : focus!.previousElementSibling
      ;(beside as HTMLElement | null)?.focus()
    } else if (tiles && event.key === "ArrowDown") {
      event.preventDefault()
      entries(root.current!).find((el) => !tiles.contains(el))?.focus()
    } else move(root.current!, event)
  }

  const onSideKeyDown = (event: React.KeyboardEvent) => {
    event.stopPropagation()
    const field = side.current!.querySelector("input")!
    const inField = document.activeElement === field
    if (event.key === "Escape" || (event.key === "ArrowLeft" && (!inField || field.value === ""))) {
      event.preventDefault()
      closeSub()
    } else if (event.key === "Tab") {
      event.preventDefault()
      closeMenu()
    } else if (inField && (event.key === "Home" || event.key === "End")) return
    else {
      // typing goes back into the field
      if (!inField && event.key.length === 1 && event.key !== " ") field.focus()
      move(side.current!, event, false)
    }
  }

  return (
    <>
      <div
        ref={root}
        role="menu"
        aria-label={headingFor(target) ?? "Actions"}
        tabIndex={-1}
        className="menu app-menu"
        data-under={under || undefined}
        style={lit}
        onKeyDown={onKeyDown}
        onContextMenu={(e) => e.preventDefault()}
      >
        {target.kind !== "setting" && (
          <div className="app-menu-top" onPointerDown={phone ? sheetDrag : undefined}>
            <MenuHead target={target} songs={songs} />
          </div>
        )}
        {groups.map((group, n) => (
          <div key={group[0].id} role="group" className={group[0].id === "play" ? "app-menu-tiles" : undefined}>
            {n > 0 && groups[n - 1][0].id !== "play" && <div role="separator" className="app-menu-line" />}
            {group.map((item) => {
              const Icon = ICONS[item.id]
              return (
                <button
                  key={item.id}
                  ref={(el) => {
                    if (el && item.submenu) triggers.current.set(item.id, el)
                  }}
                  type="button"
                  role="menuitem"
                  tabIndex={-1}
                  data-item={item.id}
                  data-danger={item.danger}
                  aria-haspopup={item.submenu ? "menu" : undefined}
                  aria-expanded={item.submenu ? sub === item.id : undefined}
                  className="menu-item"
                  onPointerMove={(e) => e.pointerType !== "touch" && hover(item, e.currentTarget)}
                  onClick={() => (item.submenu ? openSub(item.id) : run(item.id, target))}
                >
                  <span className="app-menu-icon" aria-hidden="true">
                    <Icon size={16} strokeWidth={1.75} fill={item.id === "play" ? "currentColor" : "none"} />
                  </span>
                  <span className="app-menu-word">{item.label}</span>
                  {item.submenu && <ChevronRight className="app-menu-chevron" size={14} strokeWidth={1.75} aria-hidden="true" />}
                </button>
              )
            })}
          </div>
        ))}
      </div>
      {sub && target.kind !== "setting" && (
        <div
          key={sub}
          ref={side}
          role="menu"
          aria-label={NAMES[sub]}
          className="menu app-menu app-menu-side"
          style={lit}
          onKeyDown={onSideKeyDown}
          onPointerEnter={() => clearTimeout(linger.current)}
          onContextMenu={(e) => e.preventDefault()}
        >
          {phone && (
            <div className="app-menu-top" onPointerDown={sheetDrag}>
              <button type="button" className="app-menu-back" aria-label="Back to the menu" onClick={closeSub}>
                <ChevronLeft size={22} strokeWidth={1.75} aria-hidden="true" />
                {NAMES[sub]}
              </button>
            </div>
          )}
          {sub === "tags" ? <TagList target={target} /> : <PlaylistList target={target} />}
        </div>
      )}
    </>
  )
}

/** A right-click beside the menu closes it and asks what is underneath. */
function again(event: React.MouseEvent) {
  event.preventDefault()
  const { clientX, clientY } = event
  flushSync(() => closeMenu())
  document
    .elementFromPoint(clientX, clientY)
    ?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX, clientY, button: 2 }))
}

export function AppMenu() {
  const menu = useMenu((s) => s.menu)
  const view = useSongStore((s) => s.view)

  useEffect(() => closeMenu(false), [view])
  useEffect(() => {
    if (!menu) return
    // should the focus have left the menu, Escape still closes it and nothing else
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || (e.target as Element).closest?.(".app-menu")) return
      e.preventDefault()
      e.stopPropagation()
      closeMenu()
    }
    const stop = onNewSize(() => closeMenu())
    window.addEventListener("keydown", escape, { capture: true })
    return () => {
      stop()
      window.removeEventListener("keydown", escape, { capture: true })
    }
  }, [menu])

  return (
    <>
      {menu && (
        <>
          {/* pressing beside the menu leaves the focus in it: a finger lifted after a long press lands here */}
          <div className="app-menu-backdrop" onMouseDown={(e) => e.preventDefault()} onClick={() => closeMenu()} onWheel={() => closeMenu()} onContextMenu={again} />
          <Menu key={menu.n} menu={menu} />
        </>
      )}
      <MenuDialogs />
    </>
  )
}

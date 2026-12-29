/* Enough of a browser for React to draw into under Node: a tree of nodes, no layout and no events. A thing is pressed
   by calling what it was given to call. Import this before anything that draws. Menus are their closed buttons. */
import { createElement, type ReactNode } from "react"
import { vi } from "vitest"

vi.mock("@base-ui/react/select", () => ({ Select: closed("combobox") }))
vi.mock("@base-ui/react/popover", () => ({ Popover: closed() }))

function closed(role?: string) {
  const none = () => null
  return {
    Root: ({ children }: { children: ReactNode }) => children,
    Trigger: ({ type = "button", ...props }: { type?: "button" }) => createElement("button", { type, role, ...props }),
    Portal: none, Positioner: none, Popup: none, Backdrop: none, Item: none,
  }
}

class Node {
  childNodes: Node[] = []
  parentNode: Node | null = null
  nodeValue: string | null = null
  nodeType: number
  nodeName: string
  constructor(nodeType: number, nodeName: string) {
    this.nodeType = nodeType
    this.nodeName = nodeName
  }
  get ownerDocument() { return doc }
  get firstChild(): Node | null { return this.childNodes[0] ?? null }
  get lastChild(): Node | null { return this.childNodes.at(-1) ?? null }
  get nextSibling(): Node | null { return this.parentNode?.childNodes[this.parentNode.childNodes.indexOf(this) + 1] ?? null }
  insertBefore(child: Node, before: Node | null) {
    child.parentNode?.removeChild(child)
    this.childNodes.splice(before ? this.childNodes.indexOf(before) : this.childNodes.length, 0, child)
    child.parentNode = this
    return child
  }
  appendChild(child: Node) { return this.insertBefore(child, null) }
  removeChild(child: Node) {
    this.childNodes.splice(this.childNodes.indexOf(child), 1)
    child.parentNode = null
    return child
  }
  get textContent(): string { return this.nodeValue ?? this.childNodes.map((c) => c.textContent).join("") }
  set textContent(text: string) {
    if (this.nodeType !== 1) {
      this.nodeValue = text
      return
    }
    this.childNodes = []
    if (text) this.appendChild(textNode(text))
  }
  addEventListener() {}
  removeEventListener() {}
}

class Element extends Node {
  namespaceURI = "http://www.w3.org/1999/xhtml"
  style = { setProperty() {}, removeProperty() {} }
  attributes = new Map<string, string>()
  constructor(tag: string) { super(1, tag.toUpperCase()) }
  get tagName() { return this.nodeName }
  setAttribute(name: string, value: unknown) { this.attributes.set(name, String(value)) }
  getAttribute(name: string) { return this.attributes.get(name) ?? null }
  removeAttribute(name: string) { this.attributes.delete(name) }
  focus() {}
  // no styles, so no selectors
  closest() { return null }
  querySelector() { return null }
}

function textNode(text: string) {
  const node = new Node(3, "#text")
  node.nodeValue = text
  return node
}

const doc = Object.assign(new Node(9, "#document"), {
  createElement: (tag: string) => new Element(tag),
  createElementNS: (_: string, tag: string) => new Element(tag),
  createTextNode: textNode,
  createComment: () => new Node(8, "#comment"),
  activeElement: null,
  querySelector: () => null,
})

Object.assign(globalThis, {
  window: globalThis,
  document: doc,
  HTMLIFrameElement: class {},
  addEventListener: () => {},
  removeEventListener: () => {},
  IS_REACT_ACT_ENVIRONMENT: true,
})

const { act } = await import("react")
const { createRoot } = await import("react-dom/client")

export { act }

export interface Drawn {
  /** every element whose props pass `test`, in the order of the page */
  all: (test: (props: Record<string, unknown>, element: Element) => boolean) => Record<string, unknown>[]
  text: () => string
  /** the button (or box) with this name or these words; fails when there is none */
  button: (name: string) => Record<string, unknown> | undefined
  press: (name: string, event?: Record<string, unknown>) => Promise<void>
  again: (node: React.ReactNode) => Promise<void>
  leave: () => Promise<void>
}

const propsOf = (element: Element) =>
  Object.entries(element).find(([key]) => key.startsWith("__reactProps"))?.[1] as Record<string, unknown> | undefined

const drawn = new Set<() => Promise<void>>()

/** Take down all that was drawn: what is left standing still listens to the stores. */
export async function takeDown(): Promise<void> {
  for (const leave of drawn) await leave()
  drawn.clear()
}

export async function draw(node: React.ReactNode): Promise<Drawn> {
  const container = new Element("div")
  const root = createRoot(container as unknown as HTMLElement)
  await act(async () => root.render(node))

  const all: Drawn["all"] = (test) => {
    const found: Record<string, unknown>[] = []
    const walk = (at: Node) => {
      if (at instanceof Element) {
        const props = propsOf(at)
        if (props && test(props, at)) found.push(props)
      }
      at.childNodes.forEach(walk)
    }
    walk(container)
    return found
  }
  const button: Drawn["button"] = (name) =>
    all((props, el) => el.tagName === "BUTTON" && (props["aria-label"] === name || el.textContent === name))[0]

  const leave = () => act(async () => root.unmount())
  drawn.add(leave)

  return {
    all,
    button,
    text: () => container.textContent,
    press: async (name, event = {}) => {
      const props = button(name)
      if (!props) throw new Error(`no button "${name}"`)
      await act(async () => (props.onClick as (e: unknown) => void)({ stopPropagation() {}, preventDefault() {}, ...event }))
    },
    again: (next) => act(async () => root.render(next)),
    leave,
  }
}

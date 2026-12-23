/** An entry of the side bar, whatever it opens: the chosen one lies on a fill, white and bold, its icon lit. */
export const entry = (active: boolean) =>
  `w-full flex items-center px-3 rounded-[10px] text-left cursor-pointer transition-colors duration-150 ${
    active
      ? "bg-[var(--fill-2)] font-[620] text-[var(--text)] [&_svg]:text-[var(--night-lit)]"
      : "text-[var(--text-2)] hover:bg-[var(--fill-soft)] hover:text-[var(--text)]"
  }`

/** How far a list must scroll to have all of an item in view, and no further. */
export const scrollToShow = (box: { top: number; bottom: number }, item: { top: number; bottom: number }) =>
  item.top < box.top ? item.top - box.top : item.bottom > box.bottom ? item.bottom - box.bottom : 0

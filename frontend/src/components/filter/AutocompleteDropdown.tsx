export type SuggestionItem =
  | { kind: "operator"; value: "AND" | "OR" | "NOT" }
  | { kind: "tag"; name: string; matchType: "prefix" | "substring" }

interface Props {
  suggestions: SuggestionItem[]
  selectedIndex: number
  onSelect: (item: SuggestionItem) => void
}

export function AutocompleteDropdown({ suggestions, selectedIndex, onSelect }: Props) {
  return (
    <div className="border-t border-[rgba(255,255,255,0.05)] py-1">
      {suggestions.map((item, i) => {
        const isActive = i === selectedIndex
        const activeBase = isActive
          ? "bg-[var(--fill-soft)]"
          : "hover:bg-[var(--fill-soft)]"

        if (item.kind === "operator") {
          return (
            <div
              key={item.value}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onSelect(item)}
              className={`relative px-3 py-1.5 cursor-pointer flex items-center gap-2 select-none transition-colors duration-100 ${activeBase}`}
            >
              {isActive && (
                <div className="absolute left-0 top-0 bottom-0 w-[3px] bg-[var(--night-lit)] rounded-r" />
              )}
              <span
                className="text-[13px] font-mono px-1.5 py-0.5 rounded
                           bg-[var(--fill-soft)] border border-[var(--hair)]
                           text-[var(--night-lit)] font-semibold"
              >
                {item.value}
              </span>
            </div>
          )
        }

        return (
          <div
            key={item.name}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onSelect(item)}
            className={`relative px-3 py-1.5 cursor-pointer text-[13px] select-none transition-colors duration-100 ${activeBase}
              ${item.matchType === "substring" ? "text-[var(--text-2)]" : "text-[var(--text)]"}`}
          >
            {isActive && (
              <div className="absolute left-0 top-0 bottom-0 w-[3px] bg-[var(--night-lit)] rounded-r" />
            )}
            <span className="pl-1">{item.name}</span>
          </div>
        )
      })}
    </div>
  )
}

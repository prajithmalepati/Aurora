/* Sort, among the tools in a page's head: a sign, and the order in words where there is room. */
import { ArrowUpDown } from "lucide-react"
import { Dropdown, type DropdownOption } from "./Dropdown"

interface SortToolProps<V extends string> {
  value: V
  /** the order that is on, in words */
  chosen: string
  options: DropdownOption<V>[]
  onChange: (value: V) => void
}

export function SortTool<V extends string>({ value, chosen, options, onChange }: SortToolProps<V>) {
  return (
    <Dropdown
      label={`Sort: ${chosen}`}
      value={value}
      onChange={onChange}
      options={options}
      face={
        <>
          <ArrowUpDown className="h-4 w-4" aria-hidden="true" />
          <span className="head-word">{chosen}</span>
        </>
      }
      align="end"
      className="tool"
    />
  )
}

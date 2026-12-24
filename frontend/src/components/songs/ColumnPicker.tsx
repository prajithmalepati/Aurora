import { useState, useRef, useCallback, useEffect, useMemo } from "react"
import { GripVertical, RotateCcw, Columns3 } from "lucide-react"
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core"
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable"
import { CSS } from "@dnd-kit/utilities"
import { useColumnStore, type ColumnContext } from "@/stores/columnStore"
import { TOGGLEABLE_COLUMN_IDS, DEFAULT_ORDER, FIXED_COLUMN_IDS, getColumn, type ColumnId } from "./columns"

// ── Sortable item ──────────────────────────────────────────────────
function SortableColumnItem({
  id,
  isHidden,
  noRoom,
  onToggle,
}: {
  id: ColumnId
  isHidden: boolean
  /** chosen, but the list is too narrow to show it */
  noRoom: boolean
  onToggle: () => void
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id })

  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.4 : 1,
  }

  const col = getColumn(id)

  return (
    <div
      ref={setNodeRef}
      style={style}
      className="flex items-center gap-2 px-3.5 py-1.5 text-[13px] cursor-grab select-none active:cursor-grabbing transition-colors duration-150"
    >
      <button
        type="button"
        className="flex-shrink-0 cursor-grab active:cursor-grabbing"
        {...attributes}
        {...listeners}
      >
        <GripVertical className="h-3 w-3 text-[var(--text-3)]" />
      </button>
      <button
        type="button"
        role="checkbox"
        aria-checked={!isHidden}
        onClick={onToggle}
        className="h-3.5 w-3.5 rounded-[2px] flex items-center justify-center transition-[color,background-color,border-color] duration-150 flex-shrink-0"
        style={{
          background: isHidden ? "transparent" : "var(--night-lit)",
          border: isHidden
            ? "1.5px solid var(--text-3)"
            : "1.5px solid var(--night-lit)",
        }}
      >
        {!isHidden && (
          <svg width="8" height="6" viewBox="0 0 10 8" fill="none" className="text-black">
            <path d="M1 4L3.5 6.5L9 1" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
          </svg>
        )}
      </button>
      <span className={isHidden ? "text-[var(--text-3)]" : "text-[var(--text)]"}>
        {col.label}
      </span>
      {noRoom && <span className="ml-auto text-[12px] text-[var(--text-3)]">no room</span>}
    </div>
  )
}

// ── Main picker ────────────────────────────────────────────────────
interface ColumnPickerProps {
  columnContext: ColumnContext
  noRoom: string[]
}

export function ColumnPicker({ columnContext, noRoom }: ColumnPickerProps) {
  const [open, setOpen] = useState(false)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)

  const config = useColumnStore((s) => s.getConfig(columnContext))
  const toggleVisible = useColumnStore((s) => s.toggleVisible)
  const setOrder = useColumnStore((s) => s.setOrder)
  const reset = useColumnStore((s) => s.reset)

  // Close on click outside
  useEffect(() => {
    if (!open) return
    const handler = (e: MouseEvent) => {
      if (
        panelRef.current && !panelRef.current.contains(e.target as Node) &&
        buttonRef.current && !buttonRef.current.contains(e.target as Node)
      ) {
        setOpen(false)
      }
    }
    document.addEventListener("mousedown", handler)
    return () => document.removeEventListener("mousedown", handler)
  }, [open])

  // Close on Escape
  useEffect(() => {
    if (!open) return
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false)
    }
    document.addEventListener("keydown", handler)
    return () => document.removeEventListener("keydown", handler)
  }, [open])

  // dnd-kit sensors
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )

  // Build ordered toggleable list: start from canonical set, order by config.order
  const orderedIds = useMemo(() => {
    const inOrder = config.order.filter((id) => TOGGLEABLE_COLUMN_IDS.includes(id as ColumnId)) as ColumnId[]
    const missing = TOGGLEABLE_COLUMN_IDS.filter((id) => !inOrder.includes(id))
    return [...inOrder, ...missing]
  }, [config.order])

  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      const { active, over } = event
      if (!over || active.id === over.id) return

      const oldIndex = orderedIds.indexOf(active.id as ColumnId)
      const newIndex = orderedIds.indexOf(over.id as ColumnId)
      if (oldIndex === -1 || newIndex === -1) return

      const newToggleable = arrayMove(orderedIds, oldIndex, newIndex)

      // Rebuild full order: walk DEFAULT_ORDER, pin fixed columns to their
      // canonical slots, fill toggleable slots with newToggleable in order.
      let t = 0
      const fullOrder = DEFAULT_ORDER.map((id) =>
        FIXED_COLUMN_IDS.includes(id) ? id : newToggleable[t++]
      ) as ColumnId[]
      setOrder(columnContext, fullOrder)
    },
    [orderedIds, columnContext, setOrder]
  )

  const hiddenSet = new Set(config.hidden)

  return (
    <div className="relative">
      <button
        ref={buttonRef}
        onClick={() => setOpen(!open)}
        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[13px] font-medium transition-colors duration-150 ${
          open
            ? "text-[var(--night-lit)] bg-[var(--night-lit)]/10"
            : "text-[var(--text-3)] hover:text-[var(--text-2)] hover:bg-white/[0.04]"
        }`}
      >
        <Columns3 className="h-3.5 w-3.5" />
        Columns
      </button>

      {open && (
        <div
          ref={panelRef}
          className="absolute right-0 top-full mt-1 z-50 min-w-[200px] max-w-[260px] py-1.5 rounded-lg shadow-xl border"
          style={{
            background: "var(--panel)",
            borderColor: "var(--hair)",
            boxShadow: "0 8px 30px rgba(0,0,0,0.5)",
          }}
        >
          <div className="px-3.5 py-1.5 border-b border-[var(--hair)] mb-1">
            <span className="text-[13px] font-medium text-[var(--text-2)]">
              Columns
            </span>
          </div>

          {/* Column list — dnd-kit sortable */}
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            onDragEnd={handleDragEnd}
          >
            <SortableContext items={orderedIds} strategy={verticalListSortingStrategy}>
              <div className="py-0.5">
                {orderedIds.map((id) => (
                  <SortableColumnItem
                    key={id}
                    id={id}
                    isHidden={hiddenSet.has(id)}
                    noRoom={noRoom.includes(id)}
                    onToggle={() => toggleVisible(columnContext, id)}
                  />
                ))}
              </div>
            </SortableContext>
          </DndContext>

          {/* Reset */}
          <div className="border-t border-[var(--hair)] mt-1 pt-1">
            <button
              onClick={() => { reset(columnContext); setOpen(false) }}
              className="w-full flex items-center gap-2 px-3.5 py-1.5 text-[13px] text-[var(--text-3)] hover:text-[var(--text-2)] hover:bg-white/[0.04] transition-colors"
            >
              <RotateCcw className="h-3 w-3" />
              Reset to default
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

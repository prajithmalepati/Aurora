import { useState, useRef, useCallback, useMemo } from "react"
import { Popover } from "@base-ui/react/popover"
import { GripVertical, RotateCcw, Columns3 } from "lucide-react"
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragCancelEvent,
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
      className="menu-item !min-h-7 !text-[13px] select-none !cursor-grab active:!cursor-grabbing"
    >
      <button
        type="button"
        aria-label={`Move ${col.label}`}
        className="flex-shrink-0 cursor-grab active:cursor-grabbing"
        {...attributes}
        {...listeners}
      >
        <GripVertical className="h-3 w-3 text-[var(--text-3)]" />
      </button>
      <button
        type="button"
        role="checkbox"
        aria-label={col.label}
        aria-checked={!isHidden}
        onClick={onToggle}
        className="h-3.5 w-3.5 rounded-[3px] flex items-center justify-center transition-[color,background-color,border-color] duration-150 flex-shrink-0"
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
  /** a column is being moved: Escape puts it back and leaves the list open */
  const moving = useRef(false)

  const config = useColumnStore((s) => s.getConfig(columnContext))
  const toggleVisible = useColumnStore((s) => s.toggleVisible)
  const setOrder = useColumnStore((s) => s.setOrder)
  const reset = useColumnStore((s) => s.reset)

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
      moving.current = false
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

  // the same press of Escape is still on its way to the list, and to the app, which takes the focus away
  const handleDragCancel = ({ activatorEvent }: DragCancelEvent) => {
    requestAnimationFrame(() => {
      moving.current = false
      if (activatorEvent instanceof KeyboardEvent) (activatorEvent.target as HTMLElement).focus()
    })
  }

  const hiddenSet = new Set(config.hidden)

  return (
    <Popover.Root
      open={open}
      onOpenChange={(next, details) => {
        if (!next && details.reason === "escape-key" && moving.current) {
          details.cancel()
          details.allowPropagation()
        } else setOpen(next)
      }}
    >
      <Popover.Trigger
        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[10px] text-[13px] font-medium transition-colors duration-150 ${
          open
            ? "text-[var(--night-lit)] bg-[var(--night-lit)]/10"
            : "text-[var(--text-3)] hover:text-[var(--text-2)] hover:bg-[var(--fill-soft)]"
        }`}
      >
        <Columns3 className="h-3.5 w-3.5" />
        Columns
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner align="end" sideOffset={4} collisionPadding={8} className="z-[70]">
          <Popover.Popup
            aria-label="Columns"
            className="menu max-h-[min(420px,var(--available-height))] min-w-[200px] max-w-[min(260px,var(--available-width))] overflow-y-auto overscroll-contain p-1.5 outline-none"
          >
            <div className="px-3 pb-1 pt-1.5">
              <span className="text-[13px] font-medium text-[var(--text-2)]">
                Columns
              </span>
            </div>

            {/* Column list — dnd-kit sortable */}
            <DndContext
              sensors={sensors}
              collisionDetection={closestCenter}
              onDragStart={() => { moving.current = true }}
              onDragEnd={handleDragEnd}
              onDragCancel={handleDragCancel}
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
                className="menu-item !min-h-[30px] !text-[13px] text-[var(--text-2)]"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Reset to default
              </button>
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  )
}

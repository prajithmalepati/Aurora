import type { CSSProperties, ReactNode } from "react"

interface SettingsCardProps {
  id?: string
  label: string
  title: string
  description?: string
  children: ReactNode
  className?: string
  style?: CSSProperties
}

export function SettingsCard({ id, label, title, description, children, className, style }: SettingsCardProps) {
  return (
    <div
      id={id}
      className={`rounded-2xl overflow-hidden ${className ?? ""}`}
      style={{
        background: "var(--fill-soft)",
        border: "1px solid var(--hair)",
        backdropFilter: "blur(12px)",
        ...style,
      }}
    >
      <div className="px-5 py-4 border-b border-[var(--hair)]">
        <p className="text-[13px] font-medium text-[var(--text-3)] mb-1">
          {label}
        </p>
        <p className="text-[15px] text-[var(--text)] font-medium">{title}</p>
        {description && (
          <p className="text-[13px] text-[var(--text-2)] mt-0.5">{description}</p>
        )}
      </div>
      {children}
    </div>
  )
}

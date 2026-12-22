import type { ReactNode } from "react"

interface SettingsCardProps {
  id?: string
  title: string
  description?: string
  children: ReactNode
  className?: string
}

export function SettingsCard({ id, title, description, children, className }: SettingsCardProps) {
  return (
    <section id={id} className={`card overflow-hidden ${className ?? ""}`}>
      <div className="px-5 py-4 border-b border-[var(--hair)]">
        <h2 className="sec-title text-[var(--text)]">{title}</h2>
        {description && <p className="text-[13px] text-[var(--text-2)] mt-0.5">{description}</p>}
      </div>
      {children}
    </section>
  )
}

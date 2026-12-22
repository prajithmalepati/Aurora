import type { ReactNode } from "react"
import { menuProps } from "@/components/menu/menuProps"
import { MoreButton } from "@/components/menu/MoreButton"
import { isChanged, settingTarget, type SettingName } from "@/components/menu/settings"
import { useSettingsStore } from "@/stores/settingsStore"

/** A setting's place in its card: once changed, its menu offers Reset. */
export function Setting({ name, title, className = "", style, children }: {
  name: SettingName
  title: string
  className?: string
  style?: React.CSSProperties
  children: ReactNode
}) {
  const changed = useSettingsStore((s) => isChanged(name, s))
  const target = () => settingTarget(name)
  return (
    <div {...menuProps(target)} className={`has-more relative ${className}`} style={style}>
      {children}
      {changed && <MoreButton target={target} label={`More for ${title}`} className="absolute right-0.5 top-0.5 !h-5 !w-5" />}
    </div>
  )
}

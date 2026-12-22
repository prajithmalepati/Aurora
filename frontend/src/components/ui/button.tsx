"use client"

import * as React from "react"
import { cn } from "@/lib/utils"

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "default" | "primary" | "secondary" | "ghost" | "outline" | "destructive"
  size?: "default" | "sm" | "lg" | "icon" | "icon-sm"
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant = "default", size = "default", ...props }, ref) => {
    // the pills of the whole app, see index.css
    const variants = {
      default: "btn-sec",
      primary: "btn-go",
      secondary: "btn-sec",
      ghost: "btn-quiet",
      outline: "btn-sec",
      destructive: "btn-danger",
    }

    const sizes = {
      default: "",
      sm: "btn-sm",
      lg: "",
      icon: "btn-icon",
      "icon-sm": "btn-icon !h-7 !w-7",
    }

    return (
      <button
        ref={ref}
        className={cn(variants[variant], sizes[size], className)}
        {...props}
      />
    )
  }
)

Button.displayName = "Button"

export { Button }

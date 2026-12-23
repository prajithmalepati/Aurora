/** Whether less motion was asked for. For code that moves things itself; styles have their media query. */
export const prefersStill = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false

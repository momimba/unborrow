"use client";

import { createContext, type ReactNode } from "react";

// Primary tiles opt into the token mark. Supporting rows and details
// show the ticker as text, with the same reading and copy order.
export const FigureContext = createContext<"text" | "icons" | null>(null);

export function CompactFigures({ children, icons = false }: { children: ReactNode; icons?: boolean }) {
  return <FigureContext.Provider value={icons ? "icons" : "text"}>{children}</FigureContext.Provider>;
}

"use client";
import { createContext, useContext, useState, type ReactNode } from "react";
import type { PositionInput } from "@/components/PositionPanel";

/** The position entered on the app page, shared so the assistant can read it and fill it in. Kept in memory only. */
const PositionContext = createContext<{ position: PositionInput | null; setPosition(p: PositionInput | null): void } | null>(null);

export function PositionProvider({ children }: { children: ReactNode }) {
  const [position, setPosition] = useState<PositionInput | null>(null);
  return <PositionContext.Provider value={{ position, setPosition }}>{children}</PositionContext.Provider>;
}

export function usePosition() {
  const c = useContext(PositionContext);
  if (!c) throw new Error("usePosition outside PositionProvider");
  return c;
}

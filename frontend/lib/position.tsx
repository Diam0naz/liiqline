"use client";
import { createContext, useCallback, useContext, useState, type ReactNode } from "react";
import type { PerpAsset } from "@liqline/data";
import type { PositionInput } from "@/components/PositionPanel";

interface PositionState {
  /** The perp asset the app page is working on: SOL, BTC or ETH. */
  asset: PerpAsset;
  /** Switch asset. A position on another asset is cleared: its numbers mean nothing against this price. */
  setAsset(a: PerpAsset): void;
  position: PositionInput | null;
  /** Setting a position on another asset switches the page to that asset. */
  setPosition(p: PositionInput | null): void;
}

/** The asset and position entered on the app page, shared so the assistant can read and fill them. Kept in memory only. */
const PositionContext = createContext<PositionState | null>(null);

export function PositionProvider({ children }: { children: ReactNode }) {
  const [asset, setAssetState] = useState<PerpAsset>("SOL");
  const [position, setPositionState] = useState<PositionInput | null>(null);
  const setAsset = useCallback((a: PerpAsset) => {
    setAssetState(a);
    setPositionState((p) => (p && (p.asset ?? "SOL") !== a ? null : p));
  }, []);
  const setPosition = useCallback((p: PositionInput | null) => {
    if (p) setAssetState(p.asset ?? "SOL");
    setPositionState(p);
  }, []);
  return <PositionContext.Provider value={{ asset, setAsset, position, setPosition }}>{children}</PositionContext.Provider>;
}

export function usePosition() {
  const c = useContext(PositionContext);
  if (!c) throw new Error("usePosition outside PositionProvider");
  return c;
}

import { create } from "zustand";

/**
 * Which field is selected, and where the selection came from. The side that
 * did NOT originate the selection scrolls to it: clicking a field card
 * scrolls the PDF to the highlight, clicking a highlight scrolls the panel
 * to the card.
 */
interface SelectionState {
  selectedId: string | null;
  source: "panel" | "pdf" | null;
  /** bumps on every select so re-selecting the same field re-scrolls */
  nonce: number;
  select: (id: string | null, source: "panel" | "pdf") => void;
}

export const useSelection = create<SelectionState>((set) => ({
  selectedId: null,
  source: null,
  nonce: 0,
  select: (selectedId, source) => set((s) => ({ selectedId, source, nonce: s.nonce + 1 })),
}));

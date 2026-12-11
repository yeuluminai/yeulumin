import { create } from "zustand";
import { persist, createJSONStorage, StateStorage } from "zustand/middleware";

import { idbGet, idbSet, idbDel } from "@/app/lib/idbKv";

// IndexedDB-backed storage: uploaded/generated designs are base64 images that can
// exceed localStorage's ~5MB quota.
const idbStorage: StateStorage = {
  getItem: (name) => idbGet<string>(name),
  setItem: async (name, value) => {
    await idbSet(name, value);
  },
  removeItem: (name) => idbDel(name),
};

export type ViewType = "front" | "back" | "side";
export type SizeType = "XS" | "S" | "M" | "L" | "XL" | "XXL";
export type PrintSide = "front" | "back";
export type GarmentType = "tshirt" | "hoodie" | "oversized";

// Original uploaded image + the crop/rounding applied to it, so the user can re-edit later
export interface DesignSource {
  src: string;
  crop: { x: number; y: number; w: number; h: number } | null; // in source-image pixels
  radius: number; // corner rounding, 0–50 (% of the crop's shorter side)
  aspect: string; // "free" | "1:1" | "4:3" | "3:4" | "16:9"
  // Background removal: `cutout` is `src` with a transparent background (same pixel size,
  // so `crop` applies to both). Kept after turning it off, so turning it back on is instant.
  bgRemoved?: boolean;
  cutout?: string | null;
}

// One image printed on the garment. Layers later in the list are drawn on top.
export interface DesignLayer {
  id: string;
  name: string;
  src: string; // processed image shown on the garment (square, transparent padding)
  source: DesignSource | null; // original upload + crop settings (null for AI / linked images)
  side: PrintSide;
  x: number; // horizontal offset from the chest centre (viewer's left/right on that side)
  y: number; // vertical offset
  scale: number; // print width
  rotation: number; // radians, counter-clockwise as seen when facing that side
}

export const MAX_LAYERS = 10;
export const DEFAULT_PLACEMENT = { x: 0, y: 0.05, scale: 0.35, rotation: 0 };

const newLayerId = () => `layer-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

export function createLayer(fields: Partial<DesignLayer> & Pick<DesignLayer, "src">): DesignLayer {
  return {
    id: newLayerId(),
    name: "Design",
    source: null,
    side: "front",
    ...DEFAULT_PLACEMENT,
    ...fields,
  };
}

// Designs saved before layers existed held a single image with its placement at the top level
interface LegacyDesignFields {
  customTextureUrl?: string | null;
  customPrompt?: string | null;
  designSource?: DesignSource | null;
  decalScale?: number;
  decalPosX?: number;
  decalPosY?: number;
  decalTarget?: PrintSide;
}

export function layersFromLegacy(old: LegacyDesignFields): DesignLayer[] {
  if (!old.customTextureUrl) return [];
  return [
    createLayer({
      src: old.customTextureUrl,
      name: old.customPrompt || "Design",
      source: old.designSource ?? null,
      side: old.decalTarget === "back" ? "back" : "front",
      x: old.decalPosX ?? DEFAULT_PLACEMENT.x,
      y: old.decalPosY ?? DEFAULT_PLACEMENT.y,
      scale: old.decalScale ?? DEFAULT_PLACEMENT.scale,
    }),
  ];
}

export interface ViewerState {
  color: string;
  view: ViewType;
  size: SizeType;
  quantity: number;
  customPrompt: string | null;
  layers: DesignLayer[];
  selectedLayerId: string | null;
  history: string[];
  garmentType: GarmentType;
  garmentChosen: boolean; // user has picked a garment at least once (skips the picker on reload)
  setColor: (c: string) => void;
  setView: (v: ViewType) => void;
  setSize: (s: SizeType) => void;
  setQuantity: (q: number) => void;
  setCustomPrompt: (prompt: string | null) => void;
  addToHistory: (url: string) => void;
  setGarmentType: (t: GarmentType) => void;
  // Layers
  addLayer: (layer: DesignLayer) => boolean; // false when the layer limit is reached
  updateLayer: (id: string, patch: Partial<Omit<DesignLayer, "id">>) => void;
  removeLayer: (id: string) => void;
  duplicateLayer: (id: string) => void;
  moveLayer: (id: string, dir: -1 | 1) => void; // -1 = send backward, 1 = bring forward
  selectLayer: (id: string | null) => void;
  resetLayerPlacement: (id: string) => void;
  clearLayers: () => void;
}

export const useViewerStore = create<ViewerState>()(
  persist(
    (set) => ({
      color: "#ffffff",
      view: "front",
      size: "M",
      quantity: 1,
      customPrompt: null,
      layers: [],
      selectedLayerId: null,
      history: [],
      garmentType: "tshirt",
      garmentChosen: false,
      setColor: (color) => set({ color }),
      setView: (view) => set({ view }),
      setSize: (size) => set({ size }),
      setQuantity: (quantity) => set({ quantity: Math.max(1, Math.min(99, quantity)) }),
      setCustomPrompt: (customPrompt) => set({ customPrompt }),
      addToHistory: (url) => set((state) => ({ history: [url, ...state.history.filter((h) => h !== url)].slice(0, 12) })), // limit history to 12 items
      setGarmentType: (garmentType) => set({ garmentType, garmentChosen: true }),

      addLayer: (layer) => {
        let added = false;
        set((state) => {
          if (state.layers.length >= MAX_LAYERS) return state;
          added = true;
          return { layers: [...state.layers, layer], selectedLayerId: layer.id };
        });
        return added;
      },
      updateLayer: (id, patch) =>
        set((state) => ({ layers: state.layers.map((l) => (l.id === id ? { ...l, ...patch } : l)) })),
      removeLayer: (id) =>
        set((state) => {
          const idx = state.layers.findIndex((l) => l.id === id);
          if (idx < 0) return state;
          const layers = state.layers.filter((l) => l.id !== id);
          // Keep a sensible selection: the neighbour that took its place, else the new last layer
          const nextSelected =
            state.selectedLayerId === id ? (layers[idx] ?? layers[layers.length - 1])?.id ?? null : state.selectedLayerId;
          return { layers, selectedLayerId: nextSelected };
        }),
      duplicateLayer: (id) =>
        set((state) => {
          const original = state.layers.find((l) => l.id === id);
          if (!original || state.layers.length >= MAX_LAYERS) return state;
          const copy: DesignLayer = { ...original, id: newLayerId(), x: original.x + 0.02, y: original.y - 0.02 };
          const idx = state.layers.indexOf(original);
          const layers = [...state.layers.slice(0, idx + 1), copy, ...state.layers.slice(idx + 1)];
          return { layers, selectedLayerId: copy.id };
        }),
      moveLayer: (id, dir) =>
        set((state) => {
          const idx = state.layers.findIndex((l) => l.id === id);
          const to = idx + dir;
          if (idx < 0 || to < 0 || to >= state.layers.length) return state;
          const layers = [...state.layers];
          [layers[idx], layers[to]] = [layers[to], layers[idx]];
          return { layers };
        }),
      selectLayer: (selectedLayerId) => set({ selectedLayerId }),
      resetLayerPlacement: (id) =>
        set((state) => ({ layers: state.layers.map((l) => (l.id === id ? { ...l, ...DEFAULT_PLACEMENT } : l)) })),
      clearLayers: () => set({ layers: [], selectedLayerId: null }),
    }),
    {
      name: "yeulumin-viewer-design",
      version: 1,
      storage: createJSONStorage(() => idbStorage),
      // v0 stored one image with its placement at the top level: turn it into a single layer
      migrate: (persisted, version) => {
        const state = (persisted ?? {}) as Record<string, unknown>;
        if (version < 1) {
          const layers = layersFromLegacy(state as LegacyDesignFields);
          const rest = { ...state };
          for (const k of ["customTextureUrl", "designSource", "decalScale", "decalPosX", "decalPosY", "decalTarget", "design"]) {
            delete rest[k];
          }
          return { ...rest, layers, selectedLayerId: layers[0]?.id ?? null } as unknown as ViewerState;
        }
        return state as unknown as ViewerState;
      },
      // Persist the current design only (history can hold many large images)
      partialize: (state) => ({
        color: state.color,
        view: state.view,
        size: state.size,
        quantity: state.quantity,
        customPrompt: state.customPrompt,
        layers: state.layers,
        selectedLayerId: state.selectedLayerId,
        garmentType: state.garmentType,
        garmentChosen: state.garmentChosen,
      }),
    }
  )
);

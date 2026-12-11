// Full editable copies of designs that were added to the cart, so a cart item can be
// reopened in the Design Lab. Stored in IndexedDB (images are too large for localStorage),
// keyed by the cart item id.
import { idbDel, idbGet, idbSet } from "./idbKv";
import { useViewerStore, layersFromLegacy, type ViewerState } from "@/components/viewer/useViewerStore";

export type DesignSnapshot = Pick<
  ViewerState,
  "color" | "view" | "size" | "customPrompt" | "layers" | "garmentType"
> & { style?: string };

const key = (cartItemId: string) => `cart-design:${cartItemId}`;

export function captureDesignSnapshot(style?: string): DesignSnapshot {
  const s = useViewerStore.getState();
  return {
    color: s.color,
    view: s.view,
    size: s.size,
    customPrompt: s.customPrompt,
    layers: s.layers,
    garmentType: s.garmentType,
    style,
  };
}

// Snapshots saved before layers existed hold one image with its placement at the top level
const LEGACY_KEYS = ["customTextureUrl", "designSource", "decalScale", "decalPosX", "decalPosY", "decalTarget", "design"];

function normalizeSnapshot(raw: Record<string, unknown>): DesignSnapshot {
  const layers = Array.isArray(raw.layers) ? raw.layers : layersFromLegacy(raw);
  const rest = { ...raw };
  LEGACY_KEYS.forEach((k) => delete rest[k]);
  return { ...rest, layers } as DesignSnapshot;
}

export const saveDesignSnapshot = (cartItemId: string, snapshot: DesignSnapshot) => idbSet(key(cartItemId), snapshot);
export const loadDesignSnapshot = async (cartItemId: string) => {
  const raw = await idbGet<Record<string, unknown>>(key(cartItemId));
  return raw ? normalizeSnapshot(raw) : undefined;
};
export const deleteDesignSnapshot = (cartItemId: string) => idbDel(key(cartItemId));

/**
 * One steady colour per area, for the dot beside its name (the Atlas pill, the area menu). Areas have no stored
 * colour, so it comes from the id: the same area keeps the same dot on every page and device.
 */
export const AREA_COLORS = ["#3a54d6", "#0f9d7a", "#d9822b", "#b5489a", "#2f8fd6", "#7a5bd6", "#c2453d", "#5f8a2b"] as const;

export function areaColor(id: string | null | undefined): string {
  if (!id) return "var(--muted)";
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return AREA_COLORS[h % AREA_COLORS.length]!;
}

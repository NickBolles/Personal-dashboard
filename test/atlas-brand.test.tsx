import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import sharp from "sharp";
import manifest from "@/app/manifest";
import { AtlasMark } from "@/components/brand/AtlasMark";
import { BrandLockup } from "@/components/brand/BrandLockup";
import { BRAND_NAME, BRAND_EXPANSION, BRAND_INTRO, BRAND_TAGLINE } from "@/lib/brand";
import artwork from "@/lib/brand-artwork.json";
const read = (p: string) => readFileSync(p, "utf8");

describe("Atlas Bearing identity", () => {
  it("uses the approved name, recursive expansion, introduction and tagline", () => {
    expect([BRAND_NAME, BRAND_EXPANSION, BRAND_INTRO, BRAND_TAGLINE]).toEqual([
      "Atlas",
      "Atlas: Thoughtful Life Assistant & Steward",
      "Atlas is a Thoughtful Life Assistant and Steward",
      "Carry less. Keep what matters.",
    ]);
    const html = renderToStaticMarkup(<BrandLockup />);
    expect(html).toContain("Atlas</span>");
    expect(html).not.toContain(BRAND_TAGLINE);
  });

  it("shares one geometry across the in-app mark and every SVG export", () => {
    const markup = renderToStaticMarkup(<AtlasMark className="brand-mark" />);
    expect(markup).toContain('aria-hidden="true"');
    expect(markup).toContain('focusable="false"');
    expect(markup).toContain('stroke="currentColor"');
    for (const d of artwork.paths) {
      expect(markup).toContain(d);
      expect(read("public/brand/atlas-mark.svg")).toContain(d);
      expect(read("public/icons/icon.svg")).toContain(d);
      expect(read("android/app/src/main/res/drawable/ic_launcher_mono.xml")).toContain(d);
      expect(read("android/app/src/main/res/drawable/atlas_logo.xml")).toContain(d);
    }
  });

  it("is single-colour and still by default; Tide and the living eye are opt-in", () => {
    const plain = renderToStaticMarkup(<AtlasMark />);
    expect(plain).not.toContain("linearGradient");
    expect(plain).not.toContain("atlas-eye");
    const tide = renderToStaticMarkup(<AtlasMark tone="tide" alive />);
    expect(tide).toContain("linearGradient");
    expect(tide).toMatch(/stroke="url\(#atlas-tide-[^"]+\)"/);
    for (const i of [1, 2, 3]) expect(tide).toContain(`var(--mark-${i}`);
    expect(tide).toContain('class="atlas-eye-gaze"');
    expect(tide).toContain('class="atlas-eye-blink"');
    // Two marks on one page never share a gradient id.
    const two = renderToStaticMarkup(
      <>
        <AtlasMark tone="tide" />
        <AtlasMark tone="tide" />
      </>,
    );
    const ids = [...two.matchAll(/linearGradient id="([^"]+)"/g)].map((m) => m[1]);
    expect(new Set(ids).size).toBe(2);
    // The blink and glance stop under reduced motion (the global rule) and are defined once.
    const css = read("app/globals.css");
    expect(css).toContain("@keyframes atlas-blink");
    expect(css).toContain("@keyframes atlas-gaze");
    expect(css).toMatch(/prefers-reduced-motion: reduce\)\s*\{\s*\*,\s*\*::before,\s*\*::after\s*\{\s*animation: none !important;/);
  });

  it("paints the launcher icons with the pine-to-sea gradient", () => {
    for (const file of ["public/icons/icon.svg", "public/brand/atlas-app-icon.svg", "public/brand/atlas-mark-tide.svg"]) {
      const s = read(file);
      expect(s).toContain("<linearGradient");
      for (const c of artwork.tide.stops) expect(s).toContain(c);
    }
    expect(read("android/app/src/main/res/drawable/atlas_logo.xml")).toContain("<gradient");
  });

  it("keeps the installed PWA identity, launch routes and share contract", () => {
    const m = manifest();
    expect(m.name).toBe("Atlas");
    expect(m.short_name).toBe("Atlas");
    expect(m.id).toBe("/home");
    expect(m.start_url).toBe("/home?source=pwa");
    expect(m.scope).toBe("/");
    expect(m.background_color).toBe(artwork.iconBackground);
  });

  it("exports valid, correctly sized launcher assets and a transparent push badge", async () => {
    for (const [name, size] of [
      ["icon-192.png", 192],
      ["icon-512.png", 512],
      ["maskable-192.png", 192],
      ["maskable-512.png", 512],
      ["apple-touch-icon.png", 180],
      ["badge-72.png", 72],
    ] as const) {
      const meta = await sharp(`public/icons/${name}`).metadata();
      expect([meta.format, meta.width, meta.height]).toEqual(["png", size, size]);
    }
    const { data, info } = await sharp("public/icons/maskable-512.png").ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    // Only the solid background may lie outside the PWA's central circular safe zone (radius 40%).
    let outsideGlyph = 0;
    for (let y = 0; y < info.height; y++)
      for (let x = 0; x < info.width; x++) {
        const i = (y * info.width + x) * 4;
        if (Math.hypot(x - 255.5, y - 255.5) > 204.8 && (data[i] !== 12 || data[i + 1] !== 13 || data[i + 2] !== 15)) outsideGlyph++;
      }
    expect(outsideGlyph).toBe(0);
    const badge = await sharp("public/icons/badge-72.png").ensureAlpha().raw().toBuffer();
    expect(badge[3]).toBe(0);
    expect((await sharp("app/icon.png").metadata()).width).toBe(512);
    const ico = readFileSync("app/favicon.ico");
    expect(ico.readUInt16LE(2)).toBe(1);
    expect(ico[6]).toBe(32);
    expect(readdirSync("public/brand").filter((p) => p.endsWith(".svg")).length).toBe(7);
  });
});

// Atlas Bearing identity exports. One geometry source (lib/brand-artwork.json) for React, SVG, PWA and Android.
// Run: npm run icons. No network, font downloads, external assets or signing changes.
import fs from "node:fs";
import sharp from "sharp";
import artwork from "../lib/brand-artwork.json" with { type: "json" };

const { tide, iconBackground } = artwork;
const root = "public/brand";
fs.mkdirSync(root, { recursive: true });

// Pine-to-sea Tide across the 24-unit mark, 135°: the same direction as the in-app orb.
const gradient = (id) =>
  `<defs><linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${tide.from[0]}" y1="${tide.from[1]}" x2="${tide.to[0]}" y2="${tide.to[1]}">` +
  tide.stops.map((c, i) => `<stop offset="${tide.offsets[i]}" stop-color="${c}"/>`).join("") +
  `</linearGradient></defs>`;
const glyph = (paint) =>
  artwork.paths
    .map((d) => `<path d="${d}" fill="none" stroke="${paint}" stroke-width="${artwork.strokeWidth}" stroke-linecap="round" stroke-linejoin="round"/>`)
    .join("") + `<circle cx="${artwork.core.cx}" cy="${artwork.core.cy}" r="${artwork.core.r}" fill="${paint}"/>`;
const svg = (body, viewBox = "0 0 24 24") => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}">${body}</svg>\n`;
const mark = (colour) => svg(glyph(colour));
const tideMark = svg(gradient("tide") + glyph("url(#tide)"));
const placed = (scale, body) => `<g transform="translate(256 256) scale(${scale}) translate(-12 -12)">${body}</g>`;
const icon = (radius, scale = 18) =>
  svg(`${gradient("tide")}<rect width="512" height="512" rx="${radius}" fill="${iconBackground}"/>${placed(scale, glyph("url(#tide)"))}`, "0 0 512 512");
const iconSvg = icon(112);
const maskable = icon(0, 16);
// Android adaptive foreground: glyph only, inside the 66/108 safe zone.
const adaptive = svg(gradient("tide") + placed(13.5, glyph("url(#tide)")), "0 0 512 512");

const variants = {
  "atlas-mark.svg": mark("currentColor"),
  "atlas-mark-tide.svg": tideMark,
  "atlas-mark-light.svg": mark("#14161a"),
  "atlas-mark-dark.svg": mark("#ebecee"),
  "atlas-app-icon.svg": iconSvg,
};
for (const [name, source] of Object.entries(variants)) fs.writeFileSync(`${root}/${name}`, source);
for (const [theme, colour] of [
  ["light", "#14161a"],
  ["dark", "#ebecee"],
]) {
  const wordmark = svg(
    `${gradient("tide")}${glyph("url(#tide)")}<text x="32" y="20" fill="${colour}" font-family="system-ui,sans-serif" font-size="23" font-weight="650" letter-spacing="-.65">Atlas</text>`,
    "0 0 100 28",
  );
  fs.writeFileSync(`${root}/atlas-wordmark-${theme}.svg`, wordmark);
  await sharp(Buffer.from(wordmark), { density: 384 }).resize(800, 224).png().toFile(`${root}/atlas-wordmark-${theme}.png`);
  await sharp(Buffer.from(mark(colour)), { density: 384 })
    .resize(512, 512)
    .png()
    .toFile(`${root}/atlas-mark-${theme}.png`);
}

fs.writeFileSync("public/icons/icon.svg", iconSvg);
const out = [
  ["icon-192.png", iconSvg, 192],
  ["icon-512.png", iconSvg, 512],
  ["maskable-192.png", maskable, 192],
  ["maskable-512.png", maskable, 512],
  ["apple-touch-icon.png", maskable, 180],
  // Push badge: flat, white on transparent, as Android requires.
  ["badge-72.png", mark("#ffffff"), 72],
];
for (const [name, source, size] of out) {
  await sharp(Buffer.from(source), { density: 384 }).resize(size, size).png().toFile(`public/icons/${name}`);
  console.log("wrote", name, `${size}x${size}`);
}
await sharp(Buffer.from(iconSvg), { density: 384 }).resize(512, 512).png().toFile("app/icon.png");
// A PNG-backed ICO is supported by current browsers; keep a real 32px entry.
const png = await sharp(Buffer.from(iconSvg), { density: 384 }).resize(32, 32).png().toBuffer();
const ico = Buffer.alloc(22);
ico.writeUInt16LE(1, 2);
ico.writeUInt16LE(1, 4);
ico[6] = 32;
ico[7] = 32;
ico.writeUInt16LE(1, 10);
ico.writeUInt16LE(32, 12);
ico.writeUInt32LE(png.length, 14);
ico.writeUInt32LE(22, 18);
fs.writeFileSync("app/favicon.ico", Buffer.concat([ico, png]));

// Android legacy launcher PNGs + adaptive foreground, same package/signing/resources.
const res = "android/app/src/main/res";
for (const [density, factor] of Object.entries({ mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 })) {
  fs.mkdirSync(`${res}/mipmap-${density}`, { recursive: true });
  await sharp(Buffer.from(iconSvg), { density: 384 })
    .resize(48 * factor, 48 * factor)
    .png()
    .toFile(`${res}/mipmap-${density}/ic_launcher.png`);
  await sharp(Buffer.from(adaptive), { density: 384 })
    .resize(108 * factor, 108 * factor)
    .png()
    .toFile(`${res}/mipmap-${density}/ic_launcher_foreground.png`);
}
const circle = `M${artwork.core.cx - artwork.core.r},${artwork.core.cy}a${artwork.core.r},${artwork.core.r} 0,1 0,${2 * artwork.core.r},0a${artwork.core.r},${artwork.core.r} 0,1 0,-${2 * artwork.core.r},0`;
// A monochrome vector for Android 13+ themed icons; geometry follows the same paths.
const monoPaths = artwork.paths
  .map(
    (d) =>
      `<path android:pathData="${d}" android:fillColor="@android:color/transparent" android:strokeColor="@android:color/white" android:strokeWidth="${artwork.strokeWidth}" android:strokeLineCap="round" android:strokeLineJoin="round"/>`,
  )
  .join("\n  ");
fs.writeFileSync(
  `${res}/drawable/ic_launcher_mono.xml`,
  `<?xml version="1.0" encoding="utf-8"?>\n<vector xmlns:android="http://schemas.android.com/apk/res/android" android:width="108dp" android:height="108dp" android:viewportWidth="40" android:viewportHeight="40">\n<group android:translateX="8" android:translateY="8">\n  ${monoPaths}\n<path android:pathData="${circle}" android:fillColor="@android:color/white"/>\n</group>\n</vector>\n`,
);
// The in-app logo (pairing screen): the app icon as a vector, Tide stroke included.
const aaptGradient = (attr) =>
  `<aapt:attr name="${attr}"><gradient android:type="linear" android:startX="${tide.from[0]}" android:startY="${tide.from[1]}" android:endX="${tide.to[0]}" android:endY="${tide.to[1]}">` +
  tide.stops.map((c, i) => `<item android:offset="${tide.offsets[i]}" android:color="#FF${c.slice(1).toUpperCase()}"/>`).join("") +
  `</gradient></aapt:attr>`;
const logoPaths = artwork.paths
  .map(
    (d) =>
      `<path android:pathData="${d}" android:strokeWidth="${artwork.strokeWidth}" android:strokeLineCap="round" android:strokeLineJoin="round">${aaptGradient("android:strokeColor")}</path>`,
  )
  .join("\n    ");
fs.writeFileSync(
  `${res}/drawable/atlas_logo.xml`,
  `<?xml version="1.0" encoding="utf-8"?>\n<!-- Generated by scripts/generate-icons.mjs: the Atlas Bearing app icon. -->\n<vector xmlns:android="http://schemas.android.com/apk/res/android" xmlns:aapt="http://schemas.android.com/aapt"\n    android:width="64dp" android:height="64dp" android:viewportWidth="512" android:viewportHeight="512">\n    <path android:fillColor="#FF${iconBackground.slice(1).toUpperCase()}" android:pathData="M112,0H400A112,112 0,0 1,512 112V400A112,112 0,0 1,400 512H112A112,112 0,0 1,0 400V112A112,112 0,0 1,112 0Z" />\n    <group android:translateX="40" android:translateY="40" android:scaleX="18" android:scaleY="18">\n    ${logoPaths}\n    <path android:pathData="${circle}">${aaptGradient("android:fillColor")}</path>\n    </group>\n</vector>\n`,
);
console.log("wrote Atlas Bearing SVG/PNG/ICO and Android exports");

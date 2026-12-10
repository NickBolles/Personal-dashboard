# Atlas product identity

Atlas is a Thoughtful Life Assistant and Steward.

**Atlas: Thoughtful Life Assistant & Steward**  
**Carry less. Keep what matters.**

This is a product-facing identity change, not a runtime migration. Chief of staff remains the coordinator role; Hermes remains the agent runtime. The compact Command Center, pine-to-sea Tide orb and Lagoon agent colour roles stay intact. No domain purchase or trademark claim is part of this identity.

## Compatibility boundary

Keep existing manifest id `/home`, start URL `/home?source=pwa`, scope `/`, all shortcut and share-target routes. Keep the host `jarvis.nickbolles.com`, Android package `com.nickbolles.jarvis`, signing identity and assetlinks, auth cookies, localStorage and IndexedDB keys, service-worker cache keys, API/MCP namespaces, `jarvis-ui` fenced language and schema identifiers, environment variables, repository/container/profile IDs and historical records. No storage clearing or data migration is needed for this change.

Existing external OAuth grants/GitHub App registrations may still display their registered name; this PR does not rename third-party registrations. Installed PWA launchers can retain cached labels/icons until the browser refreshes the manifest; report owner refresh steps after release, not an instant-name-change guarantee.

## Original artwork and reuse

The selected **Bearing** mark is an open A with a curved support carrying a small sky. Two alternatives (Canopy and Skyward) were explored on Nick's private identity board. These are original SVG paths, not stock art or a font glyph. `lib/brand-artwork.json` is the geometry and colour source for `AtlasMark` and `npm run icons`; `BrandLockup` pairs the mark with the name in the existing system typography.

### Tide gradient and the living eye (owner direction, Nov 26)

Nick asked for the mark to carry a gradient and to read a little like a face, with the middle dot as an eye that blinks and looks around. So:

- **Launcher and app icons** paint Bearing in the pine-to-sea Tide gradient (pine → sea teal → periwinkle, 135°, the orb's direction) on the near-black `#0c0d0f` tile. The stops are brighter than the orb's so they hold up on black.
- **In-app** `<AtlasMark tone="tide" />` uses the same gradient through `--mark-1..3`: bright stops on dark, the orb's deeper `--o1..3` on light. The header, sidebar and lockup (login, join, offline, Settings › About Atlas) use it.
- **The eye** (`alive`): the core dot blinks about every nine seconds and glances left and right now and then. It is calm on purpose and says nothing about what Atlas is doing. `prefers-reduced-motion` keeps it still (the global rule), and the offline page and every export are still.
- `tone="current"` (the default) stays single-colour for use on the Tide orb, in buttons and anywhere colour is inherited. The push badge stays flat white on transparent, and Android 13+ themed icons use the monochrome vector `ic_launcher_mono`.

Local exports are in `public/brand/` and `public/icons/`, browser metadata in `app/layout.tsx` and `app/manifest.ts`, the favicon in `app/favicon.ico`, and Android launcher exports (plus the `atlas_logo` vector on the pairing screen) in the existing resource paths. Android package and signing identities are unchanged.

## Compatibility appendix: intentional legacy names

- All lowercase protocol/storage namespaces remain, including `jarvis_session`, `jarvis.lastUsername`, service-worker cache and IndexedDB names, DOM custom events, `jarvis.work.snapshot`, MCP `jarvis_*` tool names, `jarvis-proposals`, and `jarvis-ui@1` fenced/schema identifiers. No storage clearing or key migration.
- The exact historical `Context from Jarvis:` delimiter is an internal transcript format and stays readable and emitted. Only its visible explanatory label changes to Atlas.
- The GitHub token setup URL, GitHub App default registration name and all integration redirect/webhook URLs are unchanged. Existing registrations and OAuth grants are not renamed by this PR; display copy refers to the existing grant instead of inventing an Atlas grant.
- `Jarvis` remains the actual container name and appears where an instruction specifically refers to that container. The repository/package identifiers and environment names remain legacy. Hermes, Claude and other providers retain their actual names.
- Existing projects/areas/chat titles such as `General Dev / Jarvis`, imported board aliases, fixture records and historical release/design documents remain unchanged. The daily brief's existing area lookup still finds the legacy Jarvis area. No automatic record move/rename or association backfill.
- Code symbols (`JarvisNotification`, `JarvisSpec`, `JARVIS_TARGET`, and comments about historical systems remain internal. UI labels in the fenced-block renderer may say Atlas without changing its wire language or closed catalog.

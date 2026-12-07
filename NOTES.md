# Constellation completion-time placement

Bounded owner request; no redesign, deployment, merge, settlement, migration, credential/permission change or AI outbound data change.

Assumptions / decisions

- Preserve the existing calendar arc's 6 AM–10 PM range. Stars need the entire household-local day, including midnight and late-night completions, so their horizontal axis runs midnight–midnight with the existing 4% safety inset. The key explicitly distinguishes the ranges rather than implying that a star shares the calendar's clipped scale.
- Use elapsed fraction between consecutive household-local midnights. This is proportional to actual elapsed time on 23/25-hour DST days and never merges the repeated fall-back hour. Date/time/seconds/timezone remain in details.
- Use zero horizontal jitter (exact chronology); stable hash(id) selects perpendicular scatter, bounded 28–56 CSS px from the natural curve. Collision handling may choose another bounded perpendicular candidate or hide the mark, never move it to another time. Resize preserves the time coordinate, though perpendicular placement/visibility can change around obstacles.
- Settled work's completedAt is recorded completion. A todo's real completion stamp is now carried separately through its normalized action; never derive it from due/updated/fetch time. Skylight retains existing first-observed completion records and labels them as observations, not exact completion. Missing day/time cannot be invented; older snapshots acquire the optional todo stamp on ordinary refresh, not backfill.
- Crowded marks remain in counts. Unknown completion days cannot be counted as today. The key and screen-reader omission count explain the distinction.
- Requested ai-workspace-product-design, jarvis-repo-verification and references/release-deploy.md were not available in installed skills. Read canonical repo/UI/installed Next client-boundary docs and the available shared-host verification skill. No standing deployment approval is used.
- GitHub authentication is unavailable (`gh auth status`: no logged-in hosts). Do not load credentials, retry the shepherd's blocked command or change auth. Provide local commits and durable evidence for the parent if PR/hosted CI remain blocked.

Verification uses an atomic shared heavy lock, nice 19, GOMAXPROCS/OMP/libuv/Rayon/Tokio caps 2, serial browser jobs on unique app/mock ports 3397/4197. Installed Next config source confirms CIRCLE_NODE_TOTAL=3 selects its default two static workers without a persistent repo config change. Screenshot fixtures are clearly controlled completion-source timestamps rendered through the real /brief, SkyMarks and Hotspot, not a fabricated board or production data. Durable captures live outside test-results.

## Naming and brand assets

- The precision game is called **"Heat Zone"**. That is the guest-facing name (TV header, signage, copy). "Precision" stays the internal name: the `precision/` folder, `@haier/precision`, `precision.lab`, the `"precision"` station id and the docs headings. Do not rename code; do use "Heat Zone" in anything a guest reads.
- The AO + Haier logo lockup ("Official TV & Home Appliances Partner", white, for dark backgrounds) comes from the client's EPS in `provided/`. Converted copies: `precision/display/lockup.svg` (base of the Heat Zone TV screen), `photo/src/photo_station/assets/lockup.png` (bottom band of the photo frame; regenerate the frame with `uv run python -m photo_station.imaging`) and `cloud/public/haier-ao-lockup.png` (header of the photo email). The artwork includes its own clear space; do not crop, recolour or redraw it.

## graphify

This project has a knowledge graph at graphify-out/ with god nodes, community structure, and cross-file relationships.

Rules:
- For codebase questions, first run `graphify query "<question>"` when graphify-out/graph.json exists. Use `graphify path "<A>" "<B>"` for relationships and `graphify explain "<concept>"` for focused concepts. These return a scoped subgraph, usually much smaller than GRAPH_REPORT.md or raw grep output.
- If graphify-out/wiki/index.md exists, use it for broad navigation instead of raw source browsing.
- Read graphify-out/GRAPH_REPORT.md only for broad architecture review or when query/path/explain do not surface enough context.
- After modifying code, run `graphify update .` to keep the graph current (AST-only, no API cost).

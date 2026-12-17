# Regex Pattern Creator & Tree Visualizer

A self-contained, zero-server web application for building, visualizing, simplifying, and testing **RE2-compatible** regular expressions (including NT Device paths, MUP UNC paths, and command-line invocation patterns).

## Running the App (No Webserver Needed)

Open [`index.html`](./index.html) directly in any modern browser (Chrome, Edge, Firefox, Safari) via double-click or `file://`:

- **Zero dependencies / zero CDN calls**: All HTML, CSS, and JavaScript live locally in static files and work completely offline under a strict `Content-Security-Policy` blocking outbound network access.
- **Built-in Examples**: Ships with fictionalized NT Device / MUP path and command-line script examples ready to explore.

## Features

- **Interactive Branching Tree & Alphabetical List Views**:
  - **Flow Graph (Left-to-Right SVG)**: Railroad-style branching diagram with smooth bezier forks, optional bypass arcs, pan/zoom, collapsible long branch lists, search filtering, and SVG export.
  - **Collapsible Outline Tree**: Hierarchical folder-style tree with inline `+ Branch`, `Edit`, and `Delete` controls (plus a **Split Flow + Outline** mode).
  - **Alphabetical List (A→Z)**: Expands all nested alternations and optional groups into a deduplicated, alphabetically sorted one-pattern-per-line list (preserving `[1-9]`, `.*`, `\s+`, etc.), with live search filtering, optional unescaping, per-line copy, **Copy All Lines**, and **Download .txt**.
- **Smart Path Merger & Path Normalizer**:
  - Paste raw Windows paths or commands (1 or multiple lines) and automatically normalize `C:\` → `\Device\HarddiskVolume[1-9]\`, `Program Files (x86)` → `Program\s+Files(\s+\(x86\))?`, and UNC `\\server\share` → `\Device\Mup\server\share`.
  - Automatically routes items into existing nested groups — e.g. pasting `C:\Windows\System32\diag\sysquery.exe` detects `(System32|SysWOW64|WinSxS)?\.*(...)` and offers adding `sysquery\.exe` directly to that leaf list.
- **Readable Segment Simplifier & RE2 Linter**:
  - Factors shared path segments, command prefixes, and file extensions (`\.exe`, `.ToLower()`) without breaking words into unreadable character-level tries.
  - Flags RE2 incompatibilities (lookarounds, backreferences, possessive quantifiers) and common issues like leading `..*` or redundant subsumed branches.
- **Live Branch-Attributed Test Bench**:
  - Paste sample file path or command strings and click any matching line to illuminate the exact matched branch route in green across both the Flow Graph and Outline Tree.

# SCORE editor

An editor for scores in the file format of Leland Smith's music engraving program SCORE and its Windows version WinScore: a Rust library that reads, renders, edits and writes `.mus` files, and a graphical editor built on it (Rust via WebAssembly), in the browser at https://pfefferniels.github.io/winscore/ and as a Mac app (`desktop/README.md`). Items are put on the page with the mouse, in insertion modes chosen by key (N a note, S a slur, T a text …), and every parameter is set in the side panel. A score of several pages, a `.mus` file for each (SONATA01.MUS, SONATA02.MUS …), opens and saves together: the pages have tabs in the bar at the top, F2 and F3 go to the previous and next one, and items copied on one page paste onto another. The Mac app opens `.mus` files from the Finder, and AI assistants such as Claude Code can read and edit the open score through its MCP server.

![The editor at work: a piece of clusters, typeset from an empty page with the mouse and the keys](docs/demo.gif)

The editor at work, a little faster than life: no. 8 of the pieces for the palms in Kurtág's Játékok, first the print, then the piece typeset from an empty page with the mouse and the keys (`web/scripts/demo.mjs` records it, see `web/README.md`).

## Layout

| Path | Contents |
|---|---|
| `rust/crates/score-format` | `.mus` read/write, `.DRW` symbol libraries, `.FMT` font metrics |
| `rust/crates/score-render` | items to display lists and SVG |
| `rust/crates/score-input` | the music input language (`IN`), converted to items |
| `rust/crates/score-layout` | layout commands: line up (`LI`), justify (`J`), both (`LJ`, `LJA`) |
| `rust/crates/score-edit` | editing model: item ids, selection, undo, edit commands |
| `rust/crates/score-web` | the WebAssembly API the browser app uses |
| `rust/crates/score-cli` | `score-cli render in.mus -o out.svg`, `score-cli dump in.mus` |
| `web/` | the editor, a web app (`web/README.md`) |
| `desktop/` | the editor as a desktop app for macOS, built with Tauri (`desktop/README.md`) |
| `assets/` | symbol libraries, font metrics and sample scores from the WinScore 5.01 package (`assets/README.md`) |
| `docs/` | the demo above, as an animated image |

## Build and test

```sh
cd rust && cargo test --workspace
cd web && npm install && npm run dev
```

`.github/workflows/web.yml` runs the Rust tests, the web build and its smoke test on every push and deploys `main` to GitHub Pages. `.github/workflows/mac.yml` builds the Mac app's disk image on every push (the run's artifact **WinScore-macOS**) and attaches it to a release for a tag `v…`.

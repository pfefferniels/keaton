# Keaton

A graphical music editor: like a vector graphics editor, but specialised in music. Notes, beams, slurs, lines, symbols and text are put on the page with the mouse and a few keys, every parameter of an item is at hand in the side panel, and nothing moves unless you ask it to. This suits notations that the usual notation programs make hard, such as the less common ones in contemporary music.

Keaton is built on SCORE, Leland Smith's music engraving program. It reads and writes SCORE's `.mus` files, places and draws items as SCORE does, with SCORE's own symbol libraries, and its commands follow those of SCORE and its Windows version, WinScore. It runs in the browser at https://pfefferniels.github.io/keaton/ and as a Mac app (`desktop/README.md`), where AI assistants such as Claude Code can also read and edit the open score.

![The editor at work: a piece of clusters, typeset from an empty page with the mouse and the keys](docs/demo.gif)

The editor at work, a little faster than life: no. 8 of the pieces for the palms in Kurtág's Játékok, first the print, then the piece typeset from an empty page with the mouse and the keys (`web/scripts/demo.mjs` records it).

The name comes from the [Keaton Music Typewriter](https://musicprintinghistory.org/keaton-music-typewriter/), patented by Robert H. Keaton in 1936 and 1953. It typed each symbol wherever its needle pointed on the staff paper.

## Build

```sh
cd rust && cargo test --workspace
cd web && npm install && npm run dev
```

`rust/` holds the library that reads, renders, lays out and edits `.mus` files. `web/` is the editor (`web/README.md`), and `desktop/` is the same editor as a Mac app (`desktop/README.md`).

## Credits

- **SCORE** and **WinScore** are by Leland Smith (1925–2013). The symbol libraries, font metrics and sample scores in `assets/` come from the WinScore 5.01 package and SCORE 4 for DOS, both kept at the Internet Archive ([winscore-5.01](https://archive.org/details/winscore-5.01), [score_202308](https://archive.org/details/score_202308); `assets/README.md`). The editing commands follow Smith's WinScore help, and the renderer places items by the formulas of WinScore's engine.
- **Fonts**: TeX Gyre (GUST e-foundry) and URW base35 (URW++, released by Artifex) stand in for SCORE's PostScript fonts (`web/fonts/README.md`, which also has their licences).
- **Demo**: György Kurtág, *Játékok*.
- Built with Rust, [wasm-bindgen](https://github.com/rustwasm/wasm-bindgen), [Vite](https://vite.dev) and [Tauri](https://tauri.app).

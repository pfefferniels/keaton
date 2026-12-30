// Printing and SVG export of the pages. Print puts the pages, drawn for print
// as SVG by score_render::svg, into a container that a print stylesheet
// shows alone, a page to a sheet of paper of the score's size; the app's
// chrome is hidden.
// Lines, curves and text stay vectors at the printer's resolution, and a
// PDF saved from the print dialog has real paths and text.
import type { Box } from './display';
import { loadSvgFaces } from './svg-fonts';
import { inches } from './view';

/** The page container outside the app root, which the host page may wrap. */
function printRoot(): HTMLElement {
  const existing = document.getElementById('print-page');
  if (existing) return existing;
  const root = document.createElement('div');
  root.id = 'print-page';
  root.className = 'print-page';
  document.body.append(root);
  return root;
}

/** `@page` must name the paper size, which only the score knows. */
function setPageSize(widthIn: number, heightIn: number) {
  const id = 'print-page-size';
  const style = document.getElementById(id) ?? document.head.appendChild(Object.assign(document.createElement('style'), { id }));
  style.textContent = `@page { size: ${widthIn}in ${heightIn}in; margin: 0; }`;
}

/** Prints `pages`, each drawn as the score's exportSvg draws a page, one to a sheet of paper `paper`; throws, printing nothing, when one of them is no SVG. */
export async function printPages(pages: string[], paper: Box) {
  const widthIn = inches(paper.x1 - paper.x0);
  const heightIn = inches(paper.y1 - paper.y0);
  const drawn = pages.map((svg) => {
    const parsed = new DOMParser().parseFromString(svg, 'image/svg+xml');
    if (parsed.documentElement.localName !== 'svg' || parsed.querySelector('parsererror')) {
      throw new Error('The page could not be drawn for print');
    }
    return document.importNode(parsed.documentElement, true);
  });
  // Inline in the document, its text takes the app's faces (fonts.css); the
  // container is hidden on screen, so nothing would load them before print.
  await Promise.all(drawn.map(loadSvgFaces));
  printRoot().replaceChildren(...drawn);
  setPageSize(widthIn, heightIn);
  window.print();
}

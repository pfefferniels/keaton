// SCORE's commands for stems and beams in plain words, for the side panel and
// the command list: what the beams selected do to the stems of their notes
// and to their inner beams, and which way the stems of a passage point.

/** What one of the commands does. */
export interface StemCommand {
  /** WinScore's menu id. */
  id: number;
  command: string;
  label: string;
  title: string;
  /** The command that counts notes whose stems go against the beam too. */
  both?: { id: number; command: string };
}

/** Commands under one name. */
export interface StemRow {
  label: string;
  commands: StemCommand[];
}

/** Stems that reach their beam: for beams, or notes under one. */
export const FIT: StemRow = {
  label: 'Fit stems',
  commands: [
    { id: 33054, command: 'ADJ', label: 'To beam', title: 'Every stem ends at its beam', both: { id: 33055, command: 'ADX' } },
    { id: 33056, command: 'ADF', label: 'French', title: 'Stems inside a group end at the innermost beam, the outer ones at the beam', both: { id: 33057, command: 'ADFX' } },
  ],
};

/** The inner beams of a beam, from the values of its notes. */
export const INNER: StemRow = {
  label: 'Inner beams',
  commands: [{ id: 33058, command: 'AUTO', label: 'From note values', title: 'The inner beams that 16ths, 32nds and dotted notes ask for; the stems are fitted too', both: { id: 33059, command: 'AUTOX' } }],
};

/** The same with a gap in the inner beams. */
export const BREAK: StemRow = {
  label: 'Break after',
  commands: [
    ...[1, 2, 3, 4].map((n): StemCommand => ({ id: 33063 + n, command: `SPL${n}`, label: String(n), title: `Inner beams from the note values, with a gap after ${n === 1 ? 'the first note' : `${n} notes`}` })),
    { id: 34174, command: 'SPL222', label: '2+2+2', title: 'Inner beams from the note values, with a gap after every two notes of six' },
  ],
};

/** Beams that lie between their notes. */
export const BETWEEN: StemRow = {
  label: 'Beam between',
  commands: [
    { id: 33759, command: 'CNX', label: 'Center', title: 'The beam goes midway between its notes above and below' },
    { id: 33068, command: 'ADOF', label: 'Fit ends', title: 'The beam starts and ends at the stems of its outer notes, whichever side they are on' },
  ],
};

/** Which way stems point; beams, slurs and marks follow. */
export const DIRECTION: StemRow = {
  label: 'Direction',
  commands: [
    { id: 33757, command: 'FLN', label: 'Normal', title: 'Stems up below the middle line and down from it on; beams and slurs follow' },
    { id: 33753, command: 'FLU', label: 'Up', title: 'All stems up; beams and slurs follow' },
    { id: 33754, command: 'FLD', label: 'Down', title: 'All stems down; beams and slurs follow' },
  ],
};

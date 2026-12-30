//! SCORE command lines as WinScore's menus and command bar send them.
//!
//! With items selected (WinScore's edit mode), numbers change parameters and
//! words such as `R 5`, `FLI`, `DE` or `C` act on the selection. Without a
//! selection, numbers create an item from its parameters and shortcut words
//! (`NOTE`, `TREB`, `METER34`) create one with the engine's defaults; the new
//! item is selected, as the engine puts new items straight into edit mode.

mod auto_beam;
pub mod beams;
pub mod centre;
pub mod create;
mod drawn;
pub mod groups;
pub mod item;
pub mod line;
pub mod moves;
pub mod note;
pub mod numeric;
pub mod parse;
pub mod signs;
pub mod text;

use std::collections::HashSet;

use score_format::Item;
use score_render::staff::StaffTable;
use score_render::Document as RenderDocument;

use crate::codes::{BARLINE, BEAM, NOTE, REST, SLUR};
use crate::conditional;
use crate::document::{ItemId, Transaction};
use crate::drag::Ends;
use crate::error::EditError;
use crate::group::{GroupCommand, LayoutCommand, Order};
use crate::num;
use crate::params::Draft;
use crate::session::{Deleted, Session};
use beams::StemFit;
use create::{StaffChoice, Template};
use moves::{Axis, Move};
use numeric::ParamOp;
use parse::Token;

/// Which way edit mode goes through the file.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Direction {
    Forward,
    Back,
}

/// Where edit mode goes after the selected items are deleted or left.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Next {
    direction: Direction,
    /// Whether to pass over items of other codes than the one left.
    same_code: bool,
}

const FORWARD: Next = Next { direction: Direction::Forward, same_code: false };
const BACK: Next = Next { direction: Direction::Back, same_code: false };
const FORWARD_SAME: Next = Next { direction: Direction::Forward, same_code: true };
const BACK_SAME: Next = Next { direction: Direction::Back, same_code: true };

/// What C, CC and CX edit next.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CopyMode {
    /// C: keep the edited version as a copy, restore the original, leave edit mode.
    Exit,
    /// CC: the same, then edit the copy.
    Continue,
    /// CX: the same, then edit the item after the original.
    NextItem,
}

/// Words about edit mode itself rather than about an item's parameters.
#[derive(Debug, Clone, Copy, PartialEq)]
enum SessionWord {
    /// X, or `X n` to go on with item n.
    Leave,
    Abort { exit: bool },
    Copy(CopyMode),
    Delete(Next),
    Step(Next),
    /// `I n`, `I`.
    Edit,
    /// II.
    EditLast,
    Undelete,
    /// LFT, RGT: drags move only that end of a line, slur, beam or trill.
    DragEnd(Ends),
    /// `CN [staff]`: P3 of the nearest note or rest.
    Center,
    /// PSn: remember Pn of the item in edit mode.
    SaveParam(Option<f32>),
    /// PG, PGn: give the item the last remembered parameter (or the one remembered for Pn).
    RecallParam(Option<f32>),
    /// PT n: text size in points.
    PointSize,
    /// `CT [x]`: centre text on x.
    CentreText,
    /// `CTN [staff]`, `CTX [staff]`: centre text on the nearest note, CTX without punctuation.
    CentreTextOnNote { skip_punctuation: bool },
    /// `JR [x]`: text right-justified to x.
    JustifyRight,
    /// J [left right]: text justified between two positions.
    Justify,
    /// ADJ, ADJX, ADX, ADF, ADFX: stems reach their beam.
    AdjustStems(StemFit),
    /// `CH [value]`: one duration for the whole chord.
    ChordRhythm,
    /// PST: the items cut or copied last, added again.
    Paste,
    /// QPn: the parameter the slider buttons change.
    SliderParam(usize),
    /// PCHNGn: a slider button, adding to the slider's parameter (or zeroing it).
    Slider(Option<f32>),
    /// The arrow keys (~~037x left … ~~040x down): one step.
    Arrow(Axis, f64),
    /// PGR: the page to the recto side and back (P2 ± 200).
    PageRight,
}

/// The centring words: CN (both ends to notes), CV (and levels over the
/// notes), CNL (slur from the line's start), CNR (slur to the line's end).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CentreWord {
    Ends,
    Vertical,
    LineStart,
    LineEnd,
}

/// Edit words that take their number attached as well as after a blank (WB3, EU5).
const NUMBERED_WORDS: [&str; 2] = ["WB", "EU"];

/// PCHNG0 … PCHNG14: what each slider button adds (PCHNG0 zeroes).
const SLIDER_STEPS: [Option<f32>; 15] = [
    None,
    Some(-0.1),
    Some(-0.5),
    Some(-1.0),
    Some(-5.0),
    Some(-10.0),
    Some(-20.0),
    Some(0.1),
    Some(0.5),
    Some(1.0),
    Some(5.0),
    Some(10.0),
    Some(20.0),
    Some(0.05),
    Some(-0.05),
];
/// QP2 … QP21 choose the slider's parameter.
const SLIDER_PARAMS: std::ops::RangeInclusive<usize> = 2..=21;

impl SessionWord {
    /// The meaning of an upper-case word, or `None` if it is not about edit mode.
    fn parse(word: &str) -> Option<Self> {
        match parse::split_count(word) {
            ("PS", n) => return Some(Self::SaveParam(n)),
            ("PG", n) => return Some(Self::RecallParam(n)),
            ("PCHNG", Some(n)) if n >= 0.0 && n.fract() == 0.0 => {
                return SLIDER_STEPS.get(n as usize).map(|&step| Self::Slider(step));
            }
            ("QP", Some(n)) if SLIDER_PARAMS.contains(&(n as usize)) && n.fract() == 0.0 => {
                return Some(Self::SliderParam(n as usize));
            }
            _ => {}
        }
        let arrow = match word {
            "~~037X" => Some((Axis::Horizontal, -1.0)),
            "~~038X" => Some((Axis::Vertical, 1.0)),
            "~~039X" => Some((Axis::Horizontal, 1.0)),
            "~~040X" => Some((Axis::Vertical, -1.0)),
            _ => None,
        };
        if let Some((axis, distance)) = arrow {
            return Some(Self::Arrow(axis, distance));
        }
        let parsed = match word {
            "X" => Self::Leave,
            "AB" => Self::Abort { exit: false },
            "ABX" => Self::Abort { exit: true },
            "C" => Self::Copy(CopyMode::Exit),
            "CC" => Self::Copy(CopyMode::Continue),
            "CX" => Self::Copy(CopyMode::NextItem),
            "DE" => Self::Delete(FORWARD),
            "DEN" => Self::Delete(FORWARD_SAME),
            "DEB" => Self::Delete(BACK_SAME),
            "NEX" => Self::Step(FORWARD),
            "B" => Self::Step(BACK),
            "NZ" => Self::Step(FORWARD_SAME),
            "BZ" => Self::Step(BACK_SAME),
            "I" => Self::Edit,
            "II" => Self::EditLast,
            "UND" => Self::Undelete,
            "LFT" => Self::DragEnd(Ends::Left),
            "RGT" => Self::DragEnd(Ends::Right),
            "CN" => Self::Center,
            "PT" => Self::PointSize,
            "CT" => Self::CentreText,
            "CTN" => Self::CentreTextOnNote { skip_punctuation: false },
            "CTX" => Self::CentreTextOnNote { skip_punctuation: true },
            "JR" => Self::JustifyRight,
            "J" => Self::Justify,
            "ADJ" => Self::AdjustStems(StemFit { opposite: false, french: false }),
            "ADJX" | "ADX" => Self::AdjustStems(StemFit { opposite: true, french: false }),
            "ADF" => Self::AdjustStems(StemFit { opposite: false, french: true }),
            "ADFX" => Self::AdjustStems(StemFit { opposite: true, french: true }),
            "CH" => Self::ChordRhythm,
            "PST" => Self::Paste,
            "PGR" => Self::PageRight,
            _ => return None,
        };
        Some(parsed)
    }
}

/// Whether the command of `line` is a group or layout command only (FLN, M,
/// LJ …): it starts with nothing selected and asks for an area or staves.
/// Words that also act on selected items (FLI flips them, D moves them down)
/// are not.
pub fn is_group(line: &str) -> bool {
    let tokens = parse::tokens(line);
    match tokens.first() {
        Some(Token::Word(w)) => {
            let word = w.to_ascii_uppercase();
            let group = GroupCommand::word(&word).is_some() || LayoutCommand::word(&word).is_some();
            let for_selection = SessionWord::parse(&word).is_some()
                || item::is_edit_word(&word)
                || Move::parse(&word, first_number(&tokens[1..])).is_some();
            group && !for_selection
        }
        _ => false,
    }
}

/// Whether the editor knows the command of `line`, with items selected or
/// without; menus can grey out the entries it does not.
pub fn is_supported(line: &str) -> bool {
    if conditional::parse(line).is_some() {
        return true;
    }
    if let Some(entry) = text::quick_entry(line) {
        return entry.is_ok();
    }
    let tokens = parse::tokens(line);
    match tokens.first() {
        None => false,
        Some(Token::Word(w)) => {
            let word = w.to_ascii_uppercase();
            SessionWord::parse(&word).is_some()
                || GroupCommand::word(&word).is_some()
                || LayoutCommand::word(&word).is_some()
                || auto_beam::Word::parse(&word).is_some()
                || matches!(word.as_str(), "ADOF" | "CNX" | "CV" | "CNL" | "CNR")
                || Order::word(&word).is_some()
                || Move::parse(&word, first_number(&tokens[1..])).is_some_and(Move::is_complete)
                || item::is_edit_word(&word)
                || matches!(parse::split_count(&word), (stem, Some(_)) if NUMBERED_WORDS.contains(&stem))
                || create::template(&word).is_some()
                || drawn::centred_staves(&word, &parse::numbers(&tokens[1..])).is_some()
        }
        Some(_) => numeric::param_ops(&tokens).is_some_and(|ops| ops.is_ok()),
    }
}

/// An action under way: what it does to the session and the items, which its
/// caller keeps or drops together.
pub(crate) struct Run<'a, 'd> {
    pub session: &'a mut Session,
    pub tx: &'a mut Transaction<'d>,
}

/// The first word of a line in upper case and the tokens after it. Refused as
/// unknown if the line is blank or starts with something else.
fn word_and_args(tokens: &[Token]) -> Result<(String, &[Token]), EditError> {
    match tokens.split_first() {
        Some((Token::Word(w), args)) => Ok((w.to_ascii_uppercase(), args)),
        Some((other, _)) => Err(EditError::UnknownCommand(format!("{other:?}"))),
        None => Err(EditError::UnknownCommand(String::new())),
    }
}

/// The number right after a word, or `None` if another token follows it or
/// none.
fn first_number(args: &[Token]) -> Option<f32> {
    args.first().and_then(Token::number)
}

/// An all-number line outside edit mode: the parameters of a new item. `None`
/// if any token is not a plain number.
fn plain_numbers(tokens: &[Token]) -> Option<Vec<f32>> {
    tokens.iter().map(Token::number).collect()
}

/// Codes an item can be typed in as numbers; 15 (EPS) and 16 (text) need a
/// file name or characters.
fn is_creatable_code(code: f32) -> bool {
    code.fract() == 0.0 && matches!(code as i32, 1..=14 | 17 | 18)
}

/// The index of item number `n` (1-based) of `len`, clamped to the last item,
/// as `I 99` edits the last one; `None` when there are no items.
fn clamp_item(n: f32, len: usize) -> Option<usize> {
    (len > 0).then(|| (n.max(1.0) as usize).min(len) - 1)
}

/// Where the first of `removed` was, counted among the items that are left.
/// Each index is the item's own when it was removed, after those before it.
fn gap_of_first(removed: &[Deleted]) -> usize {
    removed.iter().map(|deleted| deleted.index).reduce(|gap, index| gap - usize::from(index < gap)).unwrap_or(0)
}

impl Run<'_, '_> {
    /// Executes one command line: the answer to a waiting group command; an IF
    /// statement or quick text entry, which first end edit mode; or a command for
    /// the selected items or, when none are, for the whole score. A blank line does
    /// nothing. Refused as the methods below refuse it.
    pub fn line(&mut self, line: &str) -> Result<(), EditError> {
        if self.session.pending.is_some() {
            return self.answer_group(line);
        }
        if let Some(statement) = conditional::parse(line) {
            self.session.clear();
            return self.conditional(&statement);
        }
        if let Some(entry) = text::quick_entry(line) {
            let (characters, rest) = entry?;
            self.session.clear();
            return self.enter_text(&characters, rest);
        }
        let tokens = parse::tokens(line);
        if tokens.is_empty() {
            Ok(())
        } else if self.session.in_edit_mode() {
            self.in_edit_mode(&tokens)
        } else {
            self.outside_edit_mode(&tokens)
        }
    }

    /// Executes a line with items selected. Refused if the word is not known
    /// ([`EditError::UnknownCommand`]), needs no item in edit mode (UND, PST, PGR:
    /// [`EditError::InEditMode`]) or fits none of the selected items
    /// ([`EditError::NotForCode`]).
    fn in_edit_mode(&mut self, tokens: &[Token]) -> Result<(), EditError> {
        if let Some(ops) = numeric::param_ops(tokens) {
            return self.change_params(&ops?);
        }
        let (word, args) = word_and_args(tokens)?;
        let number = first_number(args);
        if let Some(auto) = auto_beam::Word::parse(&word).filter(|_| self.selected_codes().contains(&BEAM)) {
            return self.auto_beam(auto);
        }
        match word.as_str() {
            "CV" => return self.centre_ends(None, CentreWord::Vertical),
            "CNL" => return self.centre_ends(None, CentreWord::LineStart),
            "CNR" => return self.centre_ends(None, CentreWord::LineEnd),
            "ADOF" => return self.stem_offsets(),
            "CNX" => {
                self.center(number)?;
                return self.stem_offsets();
            }
            _ => {}
        }
        match SessionWord::parse(&word) {
            Some(SessionWord::Leave) => self.leave(number),
            Some(SessionWord::Abort { exit }) => {
                self.abort();
                if exit {
                    self.session.clear();
                }
                Ok(())
            }
            Some(SessionWord::Copy(mode)) => self.copy(mode),
            Some(SessionWord::Delete(next)) => self.delete_selected(Some(next)),
            Some(SessionWord::Step(next)) => self.step(next),
            Some(SessionWord::Edit) => self.edit_item(number),
            Some(SessionWord::EditLast) => self.edit_last(),
            Some(SessionWord::Undelete | SessionWord::Paste | SessionWord::PageRight) => {
                Err(EditError::InEditMode(word))
            }
            Some(SessionWord::SliderParam(n)) => {
                self.session.slider_param = n;
                Ok(())
            }
            Some(SessionWord::Slider(step)) => {
                let n = self.session.slider_param;
                let op = step.map_or(ParamOp::Set { n, value: 0.0 }, |delta| ParamOp::Add { n, delta });
                self.change_params(&[op])
            }
            Some(SessionWord::Arrow(axis, distance)) => {
                self.rewrite_selected(|draft| moves::shift(draft, axis, distance));
                Ok(())
            }
            Some(SessionWord::DragEnd(end)) => {
                self.session.toggle_drag_end(end);
                Ok(())
            }
            Some(SessionWord::Center) => self.center(number),
            Some(SessionWord::SaveParam(n)) => self.save_param(n.or(number)),
            Some(SessionWord::RecallParam(n)) => self.recall_param(n.or(number)),
            Some(SessionWord::PointSize) => self.point_size(number),
            Some(SessionWord::CentreText) => self.centre_text(number),
            Some(SessionWord::CentreTextOnNote { skip_punctuation }) => {
                self.centre_text_on_note(&word, number, skip_punctuation)
            }
            Some(SessionWord::JustifyRight) => self.justify_right(number),
            Some(SessionWord::Justify) => self.justify(number, args.get(1).and_then(Token::number)),
            Some(SessionWord::AdjustStems(fit)) => self.adjust_stems(fit, number),
            Some(SessionWord::ChordRhythm) => self.chord_rhythm(number),
            None => self.edit_word(&word, args),
        }
    }

    /// Executes a line with nothing selected: a new item's parameters, a command
    /// for an area or the whole score, one that selects or brings back items, or a
    /// creation word. Refused if the word is not known, needs a selection
    /// ([`EditError::NoSelection`]), or if the numbers start with a code that
    /// cannot be typed in ([`EditError::NotForCode`]).
    fn outside_edit_mode(&mut self, tokens: &[Token]) -> Result<(), EditError> {
        if let Some(values) = plain_numbers(tokens) {
            let code = values.first().copied().unwrap_or(0.0);
            if !is_creatable_code(code) {
                return Err(EditError::NotForCode { command: "new item".into(), code: code as i32 });
            }
            return self.create_item(Draft::new(&values));
        }
        let (word, args) = word_and_args(tokens)?;
        let number = first_number(args);
        if let Some(command) = GroupCommand::word(&word) {
            return self.start_group(command, args);
        }
        if let Some(command) = LayoutCommand::word(&word) {
            return self.start_layout(command, args);
        }
        let numbers = parse::numbers(args);
        if let Some(staff) = drawn::centred_staves(&word, &numbers) {
            self.centre_whole_rests(staff);
            return Ok(());
        }
        if let Some(order) = Order::word(&word) {
            return self.reorder(order);
        }
        match SessionWord::parse(&word) {
            Some(SessionWord::Leave) => self.leave(number),
            Some(SessionWord::Edit) => self.edit_item(number),
            Some(SessionWord::EditLast) => self.edit_last(),
            Some(SessionWord::Undelete) => self.undelete(),
            Some(SessionWord::Paste) => self.paste(),
            Some(SessionWord::PageRight) => self.page_right(),
            Some(SessionWord::AdjustStems(_)) => self.adjust_stems_in_area(&numbers),
            Some(_) => Err(EditError::NoSelection(word)),
            None => match create::template(&word) {
                Some(template) => self.create(&template, args),
                None if item::is_edit_word(&word) || Move::parse(&word, None).is_some() => {
                    Err(EditError::NoSelection(word))
                }
                None => Err(EditError::UnknownCommand(word)),
            },
        }
    }

    /// Executes a move, an edit word or a creation word with items selected. A word
    /// that both changes and creates items (BARD) changes the selected ones if it
    /// fits one of them; otherwise edit mode ends and it creates an item.
    fn edit_word(&mut self, word: &str, args: &[Token]) -> Result<(), EditError> {
        if let Some(mv) = Move::parse(word, first_number(args)) {
            return self.move_by(mv);
        }
        let fits_selection = self.selected_codes().iter().any(|&code| item::lookup(word, code).is_some());
        match create::template(word) {
            Some(template) if !fits_selection => {
                self.session.clear();
                self.create(&template, args)
            }
            _ if item::is_edit_word(word) => self.rewrite(word, first_number(args)),
            _ => match parse::split_count(word) {
                (stem, Some(n)) if NUMBERED_WORDS.contains(&stem) => self.rewrite(stem, Some(n)),
                _ => Err(EditError::UnknownCommand(word.to_owned())),
            },
        }
    }

    /// P1 of the selected items, in selection order.
    fn selected_codes(&self) -> Vec<i32> {
        self.selection().iter().filter_map(|&id| self.tx.doc().item(id)).map(|i| i.code()).collect()
    }

    /// The ids of the selected items, in selection order.
    fn selection(&self) -> Vec<ItemId> {
        self.session.selection().to_vec()
    }

    /// Where the selected items are in the file, in selection order.
    fn selected_places(&self) -> Vec<usize> {
        let doc = self.tx.doc();
        self.session.selection().iter().filter_map(|&id| doc.index_of(id)).collect()
    }

    /// The parameters of every item, in file order.
    fn drafts(&self) -> Vec<Draft> {
        self.tx.doc().file().items.iter().map(Draft::of).collect()
    }

    /// The items `wanted` accepts with their places in the file, in file order.
    fn items_where(&self, wanted: impl Fn(&Draft) -> bool) -> Vec<(usize, Draft)> {
        self.drafts().into_iter().enumerate().filter(|(_, draft)| wanted(draft)).collect()
    }

    /// Gives every item the draft at its place in `drafts`; items their
    /// drafts describe already record nothing.
    fn store_drafts(&mut self, drafts: &[Draft]) {
        let items = &self.tx.doc().file().items;
        let changed: Vec<(usize, &Draft)> = drafts.iter().enumerate().filter(|&(i, draft)| !draft.describes(&items[i])).collect();
        changed.into_iter().for_each(|(i, draft)| self.tx.replace_at(i, draft.to_item()));
    }

    /// Removes the items `ids`, in that order; returns what UND needs to
    /// bring them back.
    fn remove_items(&mut self, ids: impl IntoIterator<Item = ItemId>) -> Vec<Deleted> {
        ids.into_iter().filter_map(|id| self.tx.remove(id).map(|(index, item)| Deleted { index, id, item })).collect()
    }

    /// Rewrites every selected item with `change`, in selection order; unchanged
    /// items record nothing.
    pub fn rewrite_selected(&mut self, mut change: impl FnMut(&mut Draft)) {
        self.selected_places().into_iter().for_each(|index| {
            let item = &self.tx.doc().file().items[index];
            let mut draft = Draft::of(item);
            change(&mut draft);
            if !draft.describes(item) {
                self.tx.replace_at(index, draft.to_item());
            }
        });
    }

    /// `p v …`: the changes `ops` to every selected item; the engine ignores a line
    /// that would leave the item without a valid code or staff.
    fn change_params(&mut self, ops: &[ParamOp]) -> Result<(), EditError> {
        self.rewrite_selected(|draft| {
            let mut changed = draft.clone();
            ops.iter().for_each(|op| op.apply(&mut changed));
            let code_ok = changed.code() == draft.code() || is_creatable_code(changed.get(1));
            let staff_ok = changed.get(2) == draft.get(2) || changed.get(2) > 0.0;
            if code_ok && staff_ok {
                *draft = changed;
            }
        });
        Ok(())
    }

    /// R, L, U, D: moves every selected item by the distance `mv` gives on its own
    /// staff; that of the last one becomes the increment.
    fn move_by(&mut self, mv: Move) -> Result<(), EditError> {
        let staves = RenderDocument::new(self.tx.doc().file()).staves;
        let start = self.session.increments;
        let mut increments = start;
        self.rewrite_selected(|draft| {
            increments = start;
            let size = staves.get(draft.get(2) as i32).size;
            let distance = mv.distance(&mut increments, size);
            moves::shift(draft, mv.axis, distance);
        });
        self.session.increments = increments;
        Ok(())
    }

    /// An edit word, with the number `arg` typed after it, on every selected item
    /// whose code it applies to. Refused if it applies to none.
    fn rewrite(&mut self, word: &str, arg: Option<f32>) -> Result<(), EditError> {
        let codes = self.selected_codes();
        if !codes.iter().any(|&code| item::lookup(word, code).is_some()) {
            let code = codes.first().copied().unwrap_or(0);
            return Err(EditError::NotForCode { command: word.to_owned(), code });
        }
        self.rewrite_selected(|draft| {
            if let Some(entry) = item::lookup(word, draft.code()) {
                entry.op.apply(draft, arg);
            }
        });
        Ok(())
    }

    /// `CN [staff]`: the selected items moved to the P3 of the nearest note or
    /// rest on their staff (or on `staff`); a beam's ends each to their own nearest.
    fn center(&mut self, staff: Option<f32>) -> Result<(), EditError> {
        self.centre_ends(staff, CentreWord::Ends)
    }

    /// `CN [staff]`, CV, CNL, CNR, one selected item after another: CN on every item,
    /// its `staff` instead of the item's own, the others on slurs.
    fn centre_ends(&mut self, staff: Option<f32>, word: CentreWord) -> Result<(), EditError> {
        let staves = RenderDocument::new(self.tx.doc().file()).staves;
        let mut drafts = self.drafts();
        self.selected_places().into_iter().for_each(|index| {
            let changes = self.centring(&drafts, index, staff, word, &staves);
            if changes.is_empty() {
                return;
            }
            changes.into_iter().for_each(|(n, value)| drafts[index].set(n, value));
            let item = drafts[index].to_item();
            drafts[index] = Draft::of(&item);
            self.tx.replace_at(index, item);
        });
        Ok(())
    }

    /// The parameter changes `word` makes to the item at `index` of the file,
    /// which `drafts` holds; none where the word does not apply.
    fn centring(&self, drafts: &[Draft], index: usize, staff: Option<f32>, word: CentreWord, staves: &StaffTable) -> Vec<(usize, f32)> {
        let item = &drafts[index];
        let on = match word {
            CentreWord::Ends => staff.unwrap_or(item.get(2)),
            _ => item.get(2),
        };
        let others = || drafts[..index].iter().chain(&drafts[index + 1..]);
        let on_staff = |d: &&Draft| d.get(2) as i32 == on as i32;
        let targets = || -> Vec<&Draft> { others().filter(|d| centre::is_target(item, d)).filter(on_staff).collect() };
        let notes = || -> Vec<&Draft> { others().filter(|d| d.code() == NOTE).filter(on_staff).collect() };
        let step = staves.get(on as i32).step as f32;
        match (word, item.code()) {
            (CentreWord::Vertical, SLUR) => centre::vertically_centred(item, &targets(), staves).unwrap_or_default(),
            (CentreWord::LineStart, SLUR) => centre::to_line_start(item, &notes(), step),
            (CentreWord::LineEnd, SLUR) => {
                let barlines: Vec<&Draft> = others().filter(|d| d.code() == BARLINE).collect();
                centre::to_line_end(item, &barlines, &notes(), step)
            }
            (CentreWord::Vertical | CentreWord::LineStart | CentreWord::LineEnd, _) => Vec::new(),
            (CentreWord::Ends, 4..=7) => centre::centred(item, &targets(), staves),
            (CentreWord::Ends, 8 | BARLINE) => Vec::new(),
            (CentreWord::Ends, _) => self.nearest_note(on, item.get(3)).map(|x| vec![(3, x)]).unwrap_or_default(),
        }
    }

    /// P3 of the note or rest on `staff` nearest to `p3` (the first of equals),
    /// selected items left out; `None` without one.
    pub fn nearest_note(&self, staff: f32, p3: f32) -> Option<f32> {
        let selected: HashSet<&ItemId> = self.session.selection().iter().collect();
        let notes = self.tx.doc().entries().filter(|(id, item)| {
            matches!(item.code(), NOTE | REST) && item.param(2) == staff && !selected.contains(id)
        });
        num::nearest(notes.map(|(_, item)| item.param(3)).map(|x| (x, (x - p3).abs())))
    }

    /// P1 of the first selected item, for error messages; 0 when nothing is
    /// selected.
    pub fn first_selected_code(&self) -> i32 {
        self.selected_codes().first().copied().unwrap_or(0)
    }

    /// PSn: remembers Pn of the first selected item. Refused without a number, or
    /// if it is no parameter.
    fn save_param(&mut self, n: Option<f32>) -> Result<(), EditError> {
        let n = numeric::param_number(n.ok_or_else(|| EditError::BadArgument("PS".into()))?)?;
        let first = self.selection().first().and_then(|&id| self.tx.doc().item(id)).map(|item| item.param(n));
        if let Some(value) = first {
            self.session.save_param(n, value);
        }
        Ok(())
    }

    /// PG, PGn: sets the parameter remembered last, or the one remembered for Pn,
    /// on every selected item; nothing if there is none. Refused if n is no
    /// parameter.
    fn recall_param(&mut self, n: Option<f32>) -> Result<(), EditError> {
        let wanted = n.map(numeric::param_number).transpose()?;
        let Some((n, value)) = self.session.saved_param(wanted) else { return Ok(()) };
        self.rewrite_selected(|draft| draft.set(n, value));
        Ok(())
    }

    /// X, or `X n` to go on with item n: ends edit mode. `X n` is refused as
    /// [`Run::edit_item`] refuses it.
    fn leave(&mut self, item: Option<f32>) -> Result<(), EditError> {
        self.session.clear();
        match item {
            Some(n) => self.edit_item(Some(n)),
            None => Ok(()),
        }
    }

    /// Selects the item at `index` alone. Refused with the number `asked` for (0
    /// for none) if there is no such item.
    fn edit_index(&mut self, index: Option<usize>, asked: Option<f32>) -> Result<(), EditError> {
        let doc = self.tx.doc();
        let id = index.and_then(|i| doc.id_at(i)).ok_or(EditError::NoSuchItem(asked.unwrap_or(0.0) as usize))?;
        self.session.select(doc, &[id]);
        Ok(())
    }

    /// `I n` edits item n, or the last one if there are fewer; `I` alone (or `I 0`)
    /// the item last edited or entered. Refused when there are no items.
    fn edit_item(&mut self, number: Option<f32>) -> Result<(), EditError> {
        let doc = self.tx.doc();
        let index = match number {
            Some(n) if n > 0.0 => clamp_item(n, doc.len()),
            _ => self.session.current(doc).and_then(|id| doc.index_of(id)).or(doc.len().checked_sub(1)),
        };
        self.edit_index(index, number)
    }

    /// II: edits the last item. Refused when there are no items.
    fn edit_last(&mut self) -> Result<(), EditError> {
        let last = self.tx.doc().len().checked_sub(1);
        self.edit_index(last, None)
    }

    /// AB: every selected item as it was when selected.
    fn abort(&mut self) {
        self.selection().into_iter().for_each(|id| {
            if let Some(original) = self.session.original(id).cloned() {
                self.tx.replace(id, original);
            }
        });
    }

    /// C, CC, CX: each selected item that has been edited becomes a copy at the end
    /// of the file and the original returns; an item left unchanged is not copied.
    /// Then edit mode ends (C), goes on with the copies, or the originals if there
    /// are none (CC), or with the item after the last original (CX).
    fn copy(&mut self, mode: CopyMode) -> Result<(), EditError> {
        let originals = self.selection();
        let copies: Vec<ItemId> = originals
            .iter()
            .filter_map(|&id| {
                let edited = self.tx.doc().item(id)?.clone();
                let original = self.session.original(id).cloned().filter(|o| *o != edited)?;
                let copy = self.tx.append(edited);
                self.tx.replace(id, original);
                Some(copy)
            })
            .collect();
        let doc = self.tx.doc();
        let after_original = originals.last().and_then(|&id| doc.index_of(id)).and_then(|i| doc.id_at(i + 1));
        let next: Vec<ItemId> = match mode {
            CopyMode::Exit => Vec::new(),
            CopyMode::Continue if copies.is_empty() => originals.clone(),
            CopyMode::Continue => copies.clone(),
            CopyMode::NextItem => after_original.into_iter().collect(),
        };
        self.session.select(doc, &next);
        if let Some(&last) = copies.last().filter(|_| mode == CopyMode::Exit) {
            self.session.set_current(last);
        }
        Ok(())
    }

    /// The item to edit after leaving an item of `code` at `index`, or, if it was
    /// `removed`, at the gap there; `None` past either end of the file.
    fn neighbour(&self, index: usize, next: Next, code: i32, removed: bool) -> Option<ItemId> {
        let doc = self.tx.doc();
        let fits = |i: &usize| !next.same_code || doc.file().items[*i].code() == code;
        let found = match next.direction {
            Direction::Forward => (if removed { index } else { index + 1 }..doc.len()).find(fits),
            Direction::Back => (0..index).rev().find(fits),
        };
        found.and_then(|i| doc.id_at(i))
    }

    /// NEX, B, NZ, BZ: edits the item after or before the last selected one, NZ
    /// and BZ the nearest of the same code; past either end of the file edit mode
    /// ends.
    fn step(&mut self, next: Next) -> Result<(), EditError> {
        let doc = self.tx.doc();
        let Some(&last) = self.session.selection().last() else { return Ok(()) };
        let (Some(index), Some(item)) = (doc.index_of(last), doc.item(last)) else { return Ok(()) };
        let target = self.neighbour(index, next, item.code(), false);
        self.session.select(self.tx.doc(), target.as_slice());
        Ok(())
    }

    /// DE, DEN, DEB: deletes the selected items, remembering them for UND; with
    /// `next`, edit mode moves on beside the first of them, otherwise it ends.
    pub fn delete_selected(&mut self, next: Option<Next>) -> Result<(), EditError> {
        let removed = self.remove_items(self.selection());
        let target = next.zip(removed.first()).and_then(|(next, first)| self.neighbour(gap_of_first(&removed), next, first.item.code(), true));
        self.session.remember_deleted(removed);
        self.session.select(self.tx.doc(), target.as_slice());
        Ok(())
    }

    /// UND: the items deleted last back at their old places, selected. Refused when
    /// there are none left.
    fn undelete(&mut self) -> Result<(), EditError> {
        let batch = self.session.take_deleted(self.tx.doc()).ok_or(EditError::NothingToUndelete)?;
        batch.iter().rev().for_each(|d| self.tx.restore(d.index, d.id, d.item.clone()));
        let ids: Vec<ItemId> = batch.iter().map(|d| d.id).collect();
        self.session.select(self.tx.doc(), &ids);
        Ok(())
    }

    /// The staff for a new item; the current one of a file without items is 1.
    fn staff_for(&self, choice: StaffChoice) -> f32 {
        let doc = self.tx.doc();
        match choice {
            StaffChoice::Current => {
                let reference = self.session.current(doc).or(doc.ids().last().copied());
                reference.and_then(|id| doc.item(id)).map_or(1.0, |item| item.param(2))
            }
            StaffChoice::AboveHighest => {
                doc.file().items.iter().map(|item| item.param(2)).fold(0.0, f32::max).trunc() + 1.0
            }
        }
    }

    /// Appends a new item and puts it in edit mode.
    fn create_item(&mut self, draft: Draft) -> Result<(), EditError> {
        self.append_items(vec![draft.to_item()])
    }

    /// Appends items in order and selects them.
    pub fn append_items(&mut self, items: Vec<Item>) -> Result<(), EditError> {
        let ids: Vec<ItemId> = items.into_iter().map(|item| self.tx.append(item)).collect();
        self.session.select(self.tx.doc(), &ids);
        Ok(())
    }

    /// A shortcut word's item: leading numbers fill P2, P3, …; words after them
    /// are edit commands for the new item (`NOTE RHE`). Refused if one of those is.
    fn create(&mut self, template: &Template, args: &[Token]) -> Result<(), EditError> {
        let count = args.iter().take_while(|t| t.number().is_some()).count();
        let staff = self.staff_for(template.staff);
        self.create_item(template.place(staff, &parse::numbers(&args[..count])))?;
        args[count..].iter().try_for_each(|word| self.in_edit_mode(std::slice::from_ref(word)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn item_numbers_clamp_to_the_last_item() {
        assert_eq!(clamp_item(99.0, 3), Some(2));
        assert_eq!(clamp_item(2.0, 3), Some(1));
        assert_eq!(clamp_item(1.0, 0), None);
    }

    #[test]
    fn group_and_layout_commands_are_told_from_edit_words() {
        assert!(is_group("FLN") && is_group("fln 1 0 200 2") && is_group("M") && is_group("LJ 1 2"));
        assert!(!is_group("NST") && !is_group("R 5") && !is_group("FLI") && !is_group("D 2") && !is_group("1 1 50"));
    }

    #[test]
    fn only_all_number_lines_create_items() {
        assert_eq!(plain_numbers(&parse::tokens("1 1 50 3 20")), Some(vec![1.0, 1.0, 50.0, 3.0, 20.0]));
        assert_eq!(plain_numbers(&parse::tokens("/2 1")), None);
    }

    #[test]
    fn slider_words_and_arrows() {
        assert_eq!(SessionWord::parse("PCHNG0"), Some(SessionWord::Slider(None)));
        assert_eq!(SessionWord::parse("PCHNG9"), Some(SessionWord::Slider(Some(1.0))));
        assert_eq!(SessionWord::parse("QP21"), Some(SessionWord::SliderParam(21)));
        assert_eq!(SessionWord::parse("~~040X"), Some(SessionWord::Arrow(Axis::Vertical, -1.0)));
        assert!(["PCHNG15", "PCHNG1.5", "QP1", "QP22", "NOTE"].iter().all(|word| SessionWord::parse(word).is_none()));
    }

    #[test]
    fn supported_lines_are_those_known_in_some_context() {
        let known = ["x", "R 5", "RI 1", "WB3", "CWA", "CW 2", "OS", "SPL22", "METER34", "\"text\" 1", "IF P1=1 THEN DEL", "600 5"];
        assert!(known.iter().all(|line| is_supported(line)), "{known:?}");
        let unknown = ["", "RI", "\"unclosed", "46 1", "IF P1=1", "NOSUCHWORD"];
        assert!(!unknown.iter().any(|line| is_supported(line)), "{unknown:?}");
    }

    #[test]
    fn the_gap_counts_among_the_items_left() {
        let deleted = |index| Deleted { index, id: ItemId(0), item: Item::from_values(&[1.0]) };
        assert_eq!(gap_of_first(&[deleted(5), deleted(2), deleted(4)]), 4);
        assert_eq!(gap_of_first(&[deleted(1), deleted(1)]), 1);
    }

    #[test]
    fn items_with_names_or_characters_cannot_be_typed_as_numbers() {
        let creatable: Vec<i32> = (-1..=19).filter(|&code| is_creatable_code(code as f32)).collect();
        assert_eq!(creatable, (1..=14).chain(17..=18).collect::<Vec<_>>());
        assert!(!is_creatable_code(1.5));
    }
}

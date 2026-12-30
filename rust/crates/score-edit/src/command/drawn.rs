//! What WinScore's redraw after every command writes back into the items:
//! the measured length of text items (P13) and the position of centred
//! whole-bar rests (P9). A rest in edit mode gets the values drawing it
//! writes into the edit buffer (which leaving edit mode
//! stores); while no item is in edit mode, every centred rest gets its centre.

use score_format::Item;
use score_render::codes::rest;
use score_render::{Document as RenderDocument, ItemRef};

use crate::codes::REST;
use crate::command::parse::number;
use crate::command::Run;
use crate::params::Draft;

/// P6 of a rest.
const SPACING: usize = 6;
/// P9 of a rest: where its centre is, or [`CENTRED`].
const CENTRE: usize = 9;
/// P9 asking the redraw to centre a rest (CW).
const CENTRED: f32 = -1.0;
/// Rests with this P5 or a lower one fill a bar: whole, multi-bar, repeat sign,
/// bar rest.
const WHOLE_BAR: f32 = -2.0;

/// Which staves `CW n`, `CWn` or `CWA` (typed with no item in edit mode, in
/// upper case) centre the whole-bar rests of: staff n, or `Some(None)` for all.
/// `None` for any other word, and for CW without a number.
pub fn centred_staves(word: &str, args: &[f32]) -> Option<Option<f32>> {
    match word {
        "CWA" => Some(None),
        "CW" => args.first().map(|&staff| Some(staff)),
        _ => number(word.strip_prefix("CW")?).map(Some),
    }
}

impl Run<'_, '_> {
    /// CW n, CWA: every whole-bar rest (P5 <= -2) of staff n, or of all
    /// staves, gets P9 = -1, which the redraw turns into its centre.
    pub fn centre_whole_rests(&mut self, staff: Option<f32>) {
        let whole_bar = |d: &Draft| d.code() == REST && d.get(5) <= WHOLE_BAR && staff.is_none_or(|s| d.get(2) == s);
        let uncentred = self.items_where(|d| whole_bar(d) && d.get(CENTRE) != CENTRED);
        uncentred.into_iter().for_each(|(index, mut rest)| {
            rest.set(CENTRE, CENTRED);
            self.tx.replace_at(index, rest.to_item());
        });
    }

    /// Brings the items up to date with what drawing them would store: the lengths
    /// of all texts, and the places of the rests in edit mode or, when nothing is,
    /// of all centred rests.
    pub fn refresh_drawn(&mut self) {
        self.refresh_text_lengths();
        if self.session.in_edit_mode() {
            self.place_rests(|render, item, draft| {
                let p9 = rest::edit_p9(render, item);
                let p6 = rest::edit_spacing(render, item);
                p9.iter().for_each(|&v| draft.set(CENTRE, v));
                p6.iter().for_each(|&v| draft.set(SPACING, v));
                p9.is_some() || p6.is_some()
            });
        } else {
            self.place_rests(|render, item, draft| {
                rest::centre(render, item).map(|v| draft.set(CENTRE, v)).is_some()
            });
        }
    }

    /// Rewrites the rests that `place` changes and returns true for: those in edit
    /// mode while there is one, otherwise all.
    fn place_rests(&mut self, place: impl Fn(&RenderDocument<'_>, ItemRef<'_>, &mut Draft) -> bool) {
        let doc = self.tx.doc();
        let render = RenderDocument::new(doc.file());
        let selected = self.session.selection();
        let placed: Vec<(usize, Item)> = render
            .items()
            .filter(|item| item.code() == REST)
            .filter_map(|item| {
                let index = item.id.0 as usize;
                let mut draft = Draft::of(item.item);
                let in_reach = selected.is_empty() || selected.contains(&doc.id_at(index)?);
                (in_reach && place(&render, item, &mut draft)).then(|| (index, draft.to_item()))
            })
            .collect();
        placed.into_iter().for_each(|(index, item)| self.tx.replace_at(index, item));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cw_words_name_a_staff_or_all() {
        assert_eq!(centred_staves("CWA", &[]), Some(None));
        assert_eq!(centred_staves("CW", &[2.0]), Some(Some(2.0)));
        assert_eq!(centred_staves("CW3", &[]), Some(Some(3.0)));
        assert_eq!((centred_staves("CW", &[]), centred_staves("CWB", &[]), centred_staves("REST", &[1.0])), (None, None, None));
    }
}

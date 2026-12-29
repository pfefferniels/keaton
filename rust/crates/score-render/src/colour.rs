//! Item colour from P26 (WinScore help, "Color Control").
//!
//! P26 = 0 is black, 0 < P26 < 1 a grey level (0 black, 1 white), and larger
//! values a six-digit `aabbcc` of red, green and blue percentages. Colours
//! are drawn as SCORE's PostScript output sets them when printing:
//! `P26 setgray` for 0 < P26 ≤ 1, and for larger P26 `r g b setrgbcolor`
//! with each percentage over 100, from 0.989 on 1, so that 99 is 100 % as
//! the help says. (The engine's screen takes a grey g as the percentages 100·g and a percentage
//! p as the channel p · 2.56 truncated, so that 99 gives 253.)
//!
//! Opacity is this editor's own: SCORE has none. It is kept in the decimals
//! of the layer number P25, which SCORE uses as a whole number, so that
//! P25 = 2.4 is layer 2 at 40 %; no decimals (every file SCORE wrote) is
//! opaque. Text items have layer and colour in P15 and P16, with P14 = -1.

use crate::display::Colour;
use crate::document::Medium;
use crate::units::trunc;

/// White is shown in light grey on the screen so that it can still be found.
const SCREEN_WHITE: Colour = Colour { r: 235, g: 235, b: 235 };

/// Invisible staves and barlines are shown in grey 0.8 on the screen.
pub const SCREEN_INVISIBLE: Colour = Colour { r: 204, g: 204, b: 204 };

/// The colour SCORE prints for P26: true greys, and colour
/// percentages with 99 read as 100. White stays light grey on the screen.
pub fn of(p26: f32, medium: Medium) -> Colour {
    match p26 {
        1.0 if medium == Medium::Screen => SCREEN_WHITE,
        grey if grey > 0.0 && grey <= 1.0 => {
            let v = level(f64::from(grey));
            Colour { r: v, g: v, b: v }
        }
        aabbcc if aabbcc > 1.0 => {
            let n = trunc(f64::from(aabbcc));
            let part = |percent: i32| {
                let fraction = percent as f32 / PERCENT;
                level(if fraction >= FULL { 1.0 } else { f64::from(fraction) })
            };
            Colour { r: part(n / 10000), g: part(n % 10000 / 100), b: part(n % 100) }
        }
        // 0, and negative values, for which the engine sets no colour.
        _ => Colour::BLACK,
    }
}

/// The opacity, over 0 to 1, in the decimals of layer number `layer`: whole
/// percents from 1 to 99, or 1 where there are none.
pub fn opacity(layer: f32) -> f32 {
    let percent = (layer.fract().abs() * PERCENT).round();
    if (1.0..PERCENT).contains(&percent) {
        percent / PERCENT
    } else {
        1.0
    }
}

/// A percentage over 100 from this value on is 1 (REAL*4 0.989).
const FULL: f32 = 0.989;
const PERCENT: f32 = 100.0;

/// A PostScript colour level from 0 to 1 as an 8-bit channel.
fn level(value: f64) -> u8 {
    (value.clamp(0.0, 1.0) * 255.0).round() as u8
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::display::ItemId;
    use crate::document::{Document, Options};
    use score_format::{Item, MusFile, Word};

    fn printed_rgb(p26: f32, medium: Medium) -> (u8, u8, u8) {
        let c = of(p26, medium);
        (c.r, c.g, c.b)
    }

    #[test]
    fn printed_greys_are_grey() {
        let cases = [(0.333, 85), (0.5, 128), (0.75, 191), (0.999, 255), (0.001, 0)];
        cases.iter().for_each(|&(p26, v)| assert_eq!(printed_rgb(p26, Medium::Print), (v, v, v), "P26 = {p26}"));
        assert_eq!(printed_rgb(1.0, Medium::Print), (255, 255, 255));
        assert_eq!(printed_rgb(1.0, Medium::Screen), (235, 235, 235));
        assert_eq!(printed_rgb(-0.5, Medium::Screen), (0, 0, 0));
    }

    #[test]
    fn opacity_is_in_the_decimals_of_the_layer() {
        let cases = [(0.0, 1.0), (3.0, 1.0), (0.4, 0.4), (3.99, 0.99), (12.01, 0.01), (-2.5, 0.5), (0.001, 1.0), (0.999, 1.0)];
        cases.iter().for_each(|&(p25, share)| assert_eq!(opacity(p25), share, "P25 = {p25}"));
        assert_eq!(opacity(f32::NAN), 1.0);
        // Four blanks read as a number, as in a file name kept in the parameters.
        assert_eq!(opacity(f32::from_le_bytes(*b"    ")), 1.0);
    }

    #[test]
    fn printed_colours_read_99_as_full() {
        assert_eq!(printed_rgb(669975.0, Medium::Screen), (168, 255, 191));
        assert_eq!(printed_rgb(990000.0, Medium::Print), (255, 0, 0));
        assert_eq!(printed_rgb(980000.0, Medium::Print), (250, 0, 0));
        assert_eq!(printed_rgb(123456.0, Medium::Print), (31, 87, 143));
        assert_eq!(printed_rgb(2.0, Medium::Print), (0, 0, 5));
    }

    const fn characters(four: &[u8; 4]) -> f32 {
        f32::from_le_bytes(*four)
    }

    /// An item of each kind that draws, by its first parameters.
    const KINDS: [&[f32]; 16] = [
        &[1.0, 1.0, 20.0, 1.0, 12.0, 0.0, 0.5, 0.0, 11.0, 0.0, 5.0],
        &[2.0, 1.0, 20.0, 0.0, 0.0, 0.0, 1.0, 5.0],
        &[3.0, 1.0, 20.0, 0.0, 0.8],
        &[4.0, 1.0, 20.0, 3.0, 3.0, 60.0],
        &[5.0, 1.0, 20.0, 12.0, 12.0, 60.0, 3.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 3.0],
        &[6.0, 1.0, 20.0, 12.0, 12.0, 60.0, 11.0, 3.0],
        &[7.0, 1.0, 20.0, 12.0, 1.0, 60.0],
        &[8.0, 1.0, 0.0, 0.0, 1.0],
        &[9.0, 1.0, 20.0, 5.0, 10.0],
        &[10.0, 1.0, 20.0, 5.0, 12.0, 1.0, 0.0, 1.0],
        &[11.0, 1.0, 20.0, 4.0, 1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, characters(b"KBRH"), characters(b"Y.DR"), characters(b"W   ")],
        &[12.0, 1.0, 20.0, 5.0, 1.0, 4.0, 4.0],
        &[14.0, 1.0, 60.0, 1.0, 3.0],
        &[17.0, 1.0, 20.0, 0.0, 3.0],
        &[18.0, 1.0, 20.0, 0.0, 3.0, 4.0],
        &[16.0, 1.0, 20.0, 5.0, 1.0, 1.0, 1.0, 0.0, 0.0, 0.0, 0.0, 4.0, 0.0],
    ];

    #[test]
    fn every_kind_of_item_takes_colour_and_opacity() {
        let red = Colour { r: 255, g: 0, b: 0 };
        for first in KINDS {
            let code = first[0];
            let mut params = first.to_vec();
            let text = if code == 16.0 {
                params.extend([0.4, 990000.0]);
                params.insert(13, -1.0);
                b"test".to_vec()
            } else {
                params.resize(26, 0.0);
                (params[24], params[25]) = (0.4, 990000.0);
                Vec::new()
            };
            // The ledger lines of a note go with the staff unless P27 says otherwise.
            if code == 1.0 {
                params.push(1.0);
            }
            let words = |params: &[f32]| params.iter().map(|&p| Word::from_f32(p)).collect::<Vec<_>>();
            let mut file = MusFile::empty();
            file.items = vec![Item::new(words(&[8.0, 1.0, 0.0, 0.0, 1.0])), Item::with_text(words(&params), text)];
            for medium in [Medium::Screen, Medium::Print] {
                let doc = Document::with_options(&file, Options { medium, staff_numbers: false });
                let list = crate::render(&doc);
                let own = |source| source == Some(ItemId(1));
                let paints: Vec<(Colour, f32)> = list
                    .shapes
                    .iter()
                    .filter(|s| own(s.source))
                    .map(|s| (s.colour, s.opacity))
                    .chain(list.texts.iter().filter(|t| own(t.source)).map(|t| (t.colour, t.opacity)))
                    .collect();
                assert!(!paints.is_empty(), "code {code} draws");
                assert!(paints.iter().all(|&paint| paint == (red, 0.4)), "code {code} on {medium:?}: {paints:?}");
            }
        }
    }

    #[test]
    fn characters_of_a_long_file_name_are_no_opacity() {
        let opacity_with = |code: f32, p24: f32| {
            let mut params = [0.0; 26];
            (params[0], params[23], params[24]) = (code, p24, 0.4);
            let mut file = MusFile::empty();
            file.items = vec![Item::new(params.iter().map(|&p| Word::from_f32(p)).collect())];
            let doc = Document::new(&file);
            let opacity = doc.items().next().unwrap().opacity();
            opacity
        };
        assert_eq!(opacity_with(11.0, 0.0), 0.4);
        assert_eq!(opacity_with(11.0, characters(b"    ")), 0.4);
        assert_eq!(opacity_with(11.0, characters(b"NAME")), 1.0);
        assert_eq!(opacity_with(15.0, 0.0), 1.0);
    }

    #[test]
    fn ledger_lines_go_with_the_staff() {
        let words = |params: &[f32]| Item::new(params.iter().map(|&p| Word::from_f32(p)).collect());
        let mut note = vec![0.0; 26];
        note[..7].copy_from_slice(&[1.0, 1.0, 20.0, 1.0, 10.0, 0.0, 1.0]);
        note[24] = 0.4;
        let mut file = MusFile::empty();
        file.items = vec![words(&[8.0, 1.0, 0.0, 0.0, 1.0]), words(&note)];
        let list = crate::render(&Document::new(&file));
        let opacities: Vec<f32> = list.shapes.iter().filter(|s| s.source == Some(ItemId(1))).map(|s| s.opacity).collect();
        assert_eq!(opacities[0], 1.0);
        assert!(opacities.len() > 1 && opacities[1..].iter().all(|&o| o == 0.4), "{opacities:?}");
    }
}

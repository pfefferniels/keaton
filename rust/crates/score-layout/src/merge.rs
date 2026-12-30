//! Merging the event lists of the staves of a system into one master list:
//! first the markers of both lists, then the durations split wherever either staff has an
//! onset.

use crate::marker::{BARLINE, KEY};
use crate::num::at;
use crate::LayoutErrorKind;

/// Rounds a walk through event lists may take; the engine would loop on some lists.
pub const LOOP_LIMIT: usize = 100_000;

/// The entries without the barlines that directly follow another.
pub fn drop_repeated_barlines(entries: &[f32]) -> Vec<f32> {
    entries.iter().fold(Vec::new(), |mut out, &e| {
        if e != BARLINE || out.last() != Some(&e) {
            out.push(e);
        }
        out
    })
}

/// The marker merge's output with its rule for what may follow what.
struct Emitter {
    out: Vec<f32>,
    /// The entry put out last, 0 before the first. The merge also sets it to 0 or to a
    /// key to let the next marker pass.
    last: f32,
}

impl Emitter {
    /// Puts out `v` unless it is 0 or a marker right after a duration; barlines always
    /// pass.
    fn emit(&mut self, v: f32) {
        if v != 0.0 && (v > 0.0 || self.last <= 0.0 || v == BARLINE) {
            self.out.push(v);
            self.last = v;
        }
    }

    /// The entries put out, without repeated barlines.
    fn finish(&self) -> Vec<f32> {
        drop_repeated_barlines(&self.out)
    }
}

/// First merge: the master's durations with the markers of both lists in order; the staff's
/// durations are walked alongside to find where its markers belong. A marker other than a
/// barline right after a duration is dropped, unless the master has a barline after it.
///
/// # Errors
///
/// [`LayoutErrorKind::NoEnd`] after [`LOOP_LIMIT`] rounds.
pub fn merge_markers(master: &[f32], staff: &[f32]) -> Result<Vec<f32>, LayoutErrorKind> {
    let (m_len, s_len) = (master.len(), staff.len());
    let mut e = Emitter { out: Vec::new(), last: 0.0 };
    let (mut i, mut j) = (1, 1);
    for _ in 0..LOOP_LIMIT {
        let mut v = at(master, i);
        let mut s = at(staff, j);
        let mut lookahead = false;
        if s == BARLINE && !(m_len == i || v >= 0.0 || v == BARLINE) {
            // A staff barline facing master markers: emit now if the master has a barline
            // among the markers ahead.
            for k in i + 1..=m_len {
                let ahead = at(master, k);
                if ahead >= 0.0 {
                    break;
                }
                if ahead == BARLINE {
                    e.last = 0.0;
                    lookahead = true;
                    break;
                }
            }
        }
        if !lookahead {
            if v == 0.0 {
                v = s;
            }
            if v == KEY && i < m_len && at(master, i + 1) == BARLINE {
                e.last = v;
            }
        }
        if lookahead || s == 0.0 || v == s {
            e.emit(v);
        } else if v <= 0.0 {
            let take_staff = s <= 0.0 && ((v < s && !(s == BARLINE && e.last < 0.0)) || (v >= s && v == BARLINE && e.last < 0.0));
            if take_staff {
                i -= 1;
                v = s;
            } else {
                j -= 1;
            }
            e.emit(v);
        } else if s < 0.0 {
            i -= 1;
            e.emit(s);
        } else {
            // Durations on both sides: walk both until their sums meet.
            let mut acc_s = s;
            let mut acc_m = 0.0f32;
            loop {
                acc_m += v;
                e.emit(v);
                let mut d = acc_m - acc_s;
                let mut done = false;
                while d > 0.001 {
                    let j2 = loop {
                        let j2 = j + 1;
                        if s_len < j2 {
                            return Ok(e.finish());
                        }
                        s = at(staff, j2);
                        if s > 0.0 {
                            break j2;
                        }
                        if d <= 0.02 {
                            done = true;
                            break j2;
                        }
                        v = s;
                        j = j2;
                        e.emit(v);
                    };
                    if done {
                        break;
                    }
                    acc_s += s;
                    j = j2;
                    d = acc_m - acc_s;
                }
                if done || -0.001 <= d {
                    break;
                }
                let i2 = loop {
                    let i2 = i + 1;
                    if m_len < i2 {
                        return Ok(e.finish());
                    }
                    v = at(master, i2);
                    if v > 0.0 {
                        break i2;
                    }
                    if -0.02 <= d {
                        done = true;
                        break i2;
                    }
                    i = i2;
                    e.emit(v);
                };
                if done {
                    break;
                }
                i = i2;
            }
        }
        if s_len <= j && m_len <= i {
            return Ok(e.finish());
        }
        if i < m_len {
            i += 1;
        }
        if j < s_len {
            j += 1;
        }
    }
    Err(LayoutErrorKind::NoEnd)
}

/// The walk of [`merge_durations`]. It goes from one time both lists reach to the next;
/// in between, each step puts out what is left of the shorter duration at hand and takes
/// that much off the longer one.
struct DurationMerge<'a> {
    /// The master entries, durations and markers.
    master: &'a [f32],
    /// The staff's durations.
    staff: &'a [f32],
    /// The new master list so far.
    out: Vec<f32>,
    /// How many entries of `master` and `staff` are read.
    i: usize,
    j: usize,
    /// What is left of the master duration at hand, or the marker read last.
    m: f32,
    /// What is left of the staff duration at hand.
    s: f32,
    /// The time on the master's side since both sides were last taken up, the duration at
    /// hand included; `acc_s` is the same on the staff's side.
    acc_m: f32,
    acc_s: f32,
}

/// Times less than this apart, in sixteenths, are the same.
const ALIGNED: f32 = 0.01;
/// How much longer, in sixteenths, a duration may be than one it counts as equal to.
const TOLERANCE: f32 = 0.004;

impl DurationMerge<'_> {
    /// Puts out an entry. Fails with [`LayoutErrorKind::NoEnd`] where the list is far longer
    /// than the two lists merged can make it: the walk no longer gets anywhere.
    fn put(&mut self, entry: f32) -> Result<(), LayoutErrorKind> {
        if self.out.len() > LOOP_LIMIT + self.master.len() + self.staff.len() {
            return Err(LayoutErrorKind::NoEnd);
        }
        self.out.push(entry);
        Ok(())
    }

    /// Reads the next master entry into `m` and counts a duration in `acc_m`. Markers go
    /// out as they are read; the call ends at a duration or, with `stop_at_marker`, at a
    /// marker or the end of the list (`m` = 0).
    ///
    /// Fails as [`DurationMerge::put`] does, as when no duration is left.
    fn next_master(&mut self, stop_at_marker: bool) -> Result<(), LayoutErrorKind> {
        loop {
            self.i += 1;
            self.m = at(self.master, self.i);
            if self.m > 0.0 {
                self.acc_m += self.m;
                return Ok(());
            }
            self.put(self.m)?;
            if stop_at_marker {
                return Ok(());
            }
        }
    }

    /// Reads the staff's next duration into `s` and counts it in `acc_s`; 0 past the end.
    fn next_staff(&mut self) {
        self.j += 1;
        self.s = at(self.staff, self.j);
        self.acc_s += self.s;
    }

    /// Whether the two sides have reached different times.
    fn apart(&self) -> bool {
        (f64::from(self.acc_m) - f64::from(self.acc_s)).abs() >= f64::from(ALIGNED)
    }

    /// Walks both lists to the end of the master's; see [`merge_durations`].
    fn run(mut self) -> Result<Vec<f32>, LayoutErrorKind> {
        for _ in 0..LOOP_LIMIT {
            self.acc_m = 0.0;
            self.acc_s = 0.0;
            self.next_master(true)?;
            if self.m >= 0.0 {
                self.next_staff();
                let mut finished = false;
                while (f64::from(self.acc_m) - f64::from(self.acc_s)).abs() > f64::from(ALIGNED) {
                    let mut aligned = false;
                    if self.s <= self.m {
                        loop {
                            self.put(self.s)?;
                            if !self.apart() {
                                finished = true;
                                break;
                            }
                            if self.acc_s <= self.acc_m {
                                self.next_staff();
                                if f64::from(self.m) <= f64::from(self.s) + f64::from(TOLERANCE) {
                                    self.m = (f64::from(self.acc_m) - f64::from(self.acc_s) + f64::from(self.s)) as f32;
                                    aligned = true;
                                    break;
                                }
                            }
                            if f64::from(self.acc_s) - f64::from(TOLERANCE) <= f64::from(self.acc_m) {
                                continue;
                            }
                            self.next_master(false)?;
                            if f64::from(self.s) + f64::from(TOLERANCE) >= f64::from(self.m) {
                                break;
                            }
                        }
                        if finished {
                            break;
                        }
                        if !aligned {
                            self.i -= 1;
                            self.m = ((f64::from(self.acc_m) - f64::from(self.m)) - f64::from(self.acc_s) + f64::from(self.s)) as f32;
                        }
                    } else {
                        loop {
                            self.put(self.m)?;
                            if !self.apart() {
                                finished = true;
                                break;
                            }
                            if self.acc_m <= self.acc_s {
                                self.next_master(false)?;
                                if f64::from(self.s) <= f64::from(self.m) + f64::from(TOLERANCE) {
                                    self.s = (f64::from(self.acc_s) - f64::from(self.acc_m) + f64::from(self.m)) as f32;
                                    aligned = true;
                                    break;
                                }
                            }
                            if f64::from(self.acc_m) - f64::from(TOLERANCE) <= f64::from(self.acc_s) {
                                continue;
                            }
                            self.next_staff();
                            if f64::from(self.m) + f64::from(TOLERANCE) >= f64::from(self.s) {
                                break;
                            }
                        }
                        if finished {
                            break;
                        }
                        if !aligned {
                            self.j -= 1;
                            self.s = ((f64::from(self.acc_s) - f64::from(self.s)) - f64::from(self.acc_m) + f64::from(self.m)) as f32;
                        }
                    }
                    self.acc_s = self.s;
                    self.acc_m = self.m;
                }
                if !finished {
                    self.put(self.m)?;
                }
            }
            if self.master.len() <= self.i {
                return Ok(self.out);
            }
        }
        Err(LayoutErrorKind::NoEnd)
    }
}

/// Second merge: the master list with its durations split at the staff's onsets, the
/// markers in place. Where onsets of the two lists alternate without meeting, only those
/// of the list with the shorter durations remain, as in the engine: 6 6 and 4 4 4 give 4
/// 4 4. `staff_durations` holds no markers.
///
/// # Errors
///
/// [`LayoutErrorKind::NoEnd`] where the walk gets nowhere, as it may when the lists, or
/// their parts between two markers of the master, do not last equally long to within
/// [`ALIGNED`].
pub fn merge_durations(master: &[f32], staff_durations: &[f32]) -> Result<Vec<f32>, LayoutErrorKind> {
    DurationMerge { master, staff: staff_durations, out: Vec::new(), i: 0, j: 0, m: 0.0, s: 0.0, acc_m: 0.0, acc_s: 0.0 }.run()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::marker::{METER, START_CLEF};

    #[test]
    fn repeated_barlines_go() {
        assert_eq!(drop_repeated_barlines(&[4.0, BARLINE, BARLINE, 4.0, BARLINE]), [4.0, BARLINE, 4.0, BARLINE]);
    }

    #[test]
    fn durations_split_at_the_other_staffs_onsets() {
        let merged = merge_durations(&[4.0, BARLINE], &[2.0, 2.0]).unwrap();
        assert_eq!(merged, [2.0, 2.0, BARLINE]);
        let merged = merge_durations(&[1.0, 7.0, BARLINE], &[3.0, 5.0]).unwrap();
        assert_eq!(merged, [1.0, 2.0, 5.0, BARLINE]);
    }

    #[test]
    fn alternating_onsets_keep_those_of_the_shorter_durations() {
        let thirds = [4.0, 4.0, 4.0];
        assert_eq!(merge_durations(&[6.0, 6.0, BARLINE], &thirds).unwrap(), [4.0, 4.0, 4.0, BARLINE]);
        assert_eq!(merge_durations(&[4.0, 4.0, 4.0, BARLINE], &[6.0, 6.0]).unwrap(), [4.0, 4.0, 4.0, BARLINE]);
    }

    #[test]
    fn lists_that_never_meet_are_refused() {
        assert_eq!(merge_durations(&[16.0, BARLINE], &[16.024]), Err(LayoutErrorKind::NoEnd));
    }

    #[test]
    fn markers_of_both_lists_stay_in_order() {
        let master = [START_CLEF, KEY, 4.0, BARLINE, 4.0, BARLINE];
        let staff = [START_CLEF, METER, 2.0, 2.0, 4.0, BARLINE];
        let merged = merge_markers(&master, &staff).unwrap();
        assert_eq!(merged, [START_CLEF, KEY, METER, 4.0, BARLINE, 4.0, BARLINE]);
    }

    #[test]
    fn only_barlines_of_the_staff_pass_after_a_duration() {
        let master = [4.0, 4.0, BARLINE];
        assert_eq!(merge_markers(&master, &[4.0, BARLINE, 4.0, BARLINE]).unwrap(), [4.0, BARLINE, 4.0, BARLINE]);
        assert_eq!(merge_markers(&master, &[4.0, KEY, 4.0, BARLINE]).unwrap(), master);
    }
}

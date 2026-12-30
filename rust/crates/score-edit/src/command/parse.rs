//! Splitting a SCORE command line into tokens.
//!
//! Tokens are separated by blanks or commas. A token is a number, a
//! parameter number marked `/p` (relative change) or `//p` (transfer), or a
//! word. `R10`-style words with a count attached are split by the command
//! tables, which know which words end in digits of their own (`RH32`, `BEAM2`).

/// A number, marked parameter number or word of a command line.
#[derive(Debug, Clone, PartialEq)]
pub enum Token {
    Number(f32),
    /// `/p`: add the next number to parameter p.
    Relative(f32),
    /// `//p`: copy parameter q (the next number) into parameter p.
    Transfer(f32),
    /// Anything else, as typed.
    Word(String),
}

impl Token {
    /// The value of a plain number; `None` for every other token.
    pub fn number(&self) -> Option<f32> {
        match self {
            Token::Number(n) => Some(*n),
            _ => None,
        }
    }
}

/// The value of a number as SCORE accepts it: `5`, `-.5`, `12.25`, `+3`;
/// `None` for anything else, an exponent included.
pub fn number(text: &str) -> Option<f32> {
    let digits = text.strip_prefix(['+', '-']).unwrap_or(text);
    let well_formed = digits.chars().any(|c| c.is_ascii_digit())
        && digits.chars().all(|c| c.is_ascii_digit() || c == '.')
        && digits.matches('.').count() <= 1;
    well_formed.then(|| text.parse().ok()).flatten()
}

/// The token `text`, which is not empty, stands for.
fn token(text: &str) -> Token {
    // A trailing slash ends a line of rhythm input; the engine reads `4/` as 4.
    if let Some(n) = text.strip_suffix('/').filter(|t| !t.starts_with('/')).and_then(number) {
        return Token::Number(n);
    }
    if let Some(n) = text.strip_prefix("//").and_then(number) {
        Token::Transfer(n)
    } else if let Some(n) = text.strip_prefix('/').and_then(number) {
        Token::Relative(n)
    } else if let Some(n) = number(text) {
        Token::Number(n)
    } else {
        Token::Word(text.to_owned())
    }
}

/// The tokens of `line` in order; none for a blank line.
pub fn tokens(line: &str) -> Vec<Token> {
    line.split([' ', ',', '\t']).filter(|t| !t.is_empty()).map(token).collect()
}

/// The numbers among `tokens`, in order; other tokens are passed over.
pub fn numbers(tokens: &[Token]) -> Vec<f32> {
    tokens.iter().filter_map(Token::number).collect()
}

/// A line of quick text entry, `"text" p2 p3 …`: the text between the quotes
/// and the rest of the line, or `None` if the line does not start with a quote.
/// An unclosed quote is an error, as in the engine.
pub fn quoted(line: &str) -> Option<Option<(&str, &str)>> {
    let after = line.trim_start().strip_prefix('"')?;
    Some(after.split_once('"'))
}

/// Splits a count off the end of a word: `R10` gives `("R", 10)`. A word
/// without letters before the count, or whose digits are not a number at its
/// end, stays whole.
pub fn split_count(word: &str) -> (&str, Option<f32>) {
    let start = word.find(|c: char| c.is_ascii_digit() || c == '.' || c == '-').unwrap_or(word.len());
    match number(&word[start..]) {
        Some(n) if start > 0 => (&word[..start], Some(n)),
        _ => (word, None),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbers_words_and_marked_parameters() {
        assert_eq!(
            tokens("/19 -.5, //5 4 NOTE"),
            vec![
                Token::Relative(19.0),
                Token::Number(-0.5),
                Token::Transfer(5.0),
                Token::Number(4.0),
                Token::Word("NOTE".into())
            ]
        );
    }

    #[test]
    fn a_trailing_slash_is_ignored_after_numbers() {
        assert_eq!(tokens("12 16/"), [Token::Number(12.0), Token::Number(16.0)]);
        assert_eq!(tokens("10./ Q/"), [Token::Number(10.0), Token::Word("Q/".into())]);
    }

    #[test]
    fn words_with_signs_stay_words() {
        assert_eq!(tokens("ENH+1 -A + CR-"), ["ENH+1", "-A", "+", "CR-"].map(|w| Token::Word(w.into())));
    }

    #[test]
    fn number_forms() {
        assert_eq!(number(".8"), Some(0.8));
        assert_eq!(number("12.25"), Some(12.25));
        assert_eq!(number("+3"), Some(3.0));
        assert_eq!(number("-9999"), Some(-9999.0));
        assert_eq!(number("."), None);
        assert_eq!(number("1.2.3"), None);
        assert_eq!(number("5e3"), None);
    }

    #[test]
    fn quoted_text_and_the_rest() {
        assert_eq!(quoted(r#""_15A stitch, in time" 3 20 14"#), Some(Some(("_15A stitch, in time", " 3 20 14"))));
        assert_eq!(quoted(r#""unclosed 1 2"#), Some(None));
        assert_eq!(quoted("NOTE 1"), None);
    }

    #[test]
    fn counts_split_off_words() {
        assert_eq!(split_count("R10"), ("R", Some(10.0)));
        assert_eq!(split_count("U"), ("U", None));
        assert_eq!(split_count("L.5"), ("L", Some(0.5)));
        assert_eq!(split_count("10"), ("10", None));
    }
}

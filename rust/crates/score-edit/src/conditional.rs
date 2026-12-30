//! Conditional editing (WinScore help, "Conditional Editing"): a statement
//! `IF condition THEN changes` applied to every item of the score, e.g.
//! `IF P3 > 100 AND (P1=9 OR P1=18) THEN P3=P3-20, P11=5` or `… THEN DEL`.

use crate::command::parse::number;
use crate::params::{Draft, MAX_PARAM};

/// An arithmetic expression over the parameters of an item.
#[derive(Debug, Clone, PartialEq)]
pub enum Expr {
    Number(f32),
    /// Pn, 1 to [`MAX_PARAM`].
    Param(usize),
    /// MOD(Pn, x): the remainder of Pn divided by x, with the sign of Pn.
    Modulo(Box<Expr>, Box<Expr>),
    Binary(Box<Expr>, Arithmetic, Box<Expr>),
}

/// What joins two values: `+`, `-`, `*` or `/`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Arithmetic {
    Add,
    Subtract,
    Multiply,
    Divide,
}

/// How two values compare: `=`, `<>` or `~`, `<`, `>`, `<=` or `{`, `>=` or
/// `}`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Comparison {
    Equal,
    NotEqual,
    Less,
    Greater,
    LessOrEqual,
    GreaterOrEqual,
}

/// Which items a statement changes.
#[derive(Debug, Clone, PartialEq)]
pub enum Condition {
    Compare(Expr, Comparison, Expr),
    And(Box<Condition>, Box<Condition>),
    Or(Box<Condition>, Box<Condition>),
}

/// One thing a statement does to an item for which its condition holds.
#[derive(Debug, Clone, PartialEq)]
pub enum Action {
    /// Pn = x.
    Set(usize, Expr),
    /// DEL: the item is deleted.
    Delete,
    /// CUT: the item stays, and a copy is kept for pasting (PST).
    Cut,
    /// RGB n, GRA n, BLA: the colour or grey (see [`Draft::set_colour`]).
    Colour(f32),
}

/// `IF condition THEN action, action, …`.
#[derive(Debug, Clone, PartialEq)]
pub struct Statement {
    pub condition: Condition,
    /// In the order typed; at least one.
    pub actions: Vec<Action>,
}

impl Expr {
    /// The value for an item. Division by zero gives an infinity or NaN.
    pub fn value(&self, draft: &Draft) -> f32 {
        match self {
            Expr::Number(n) => *n,
            Expr::Param(n) => draft.get(*n),
            Expr::Modulo(a, b) => a.value(draft) % b.value(draft),
            Expr::Binary(a, op, b) => {
                let (a, b) = (a.value(draft), b.value(draft));
                match op {
                    Arithmetic::Add => a + b,
                    Arithmetic::Subtract => a - b,
                    Arithmetic::Multiply => a * b,
                    Arithmetic::Divide => a / b,
                }
            }
        }
    }
}

impl Condition {
    /// Whether the condition holds for an item; a comparison with NaN holds only
    /// as `<>`.
    pub fn holds(&self, draft: &Draft) -> bool {
        match self {
            Condition::Compare(a, op, b) => {
                let (a, b) = (a.value(draft), b.value(draft));
                match op {
                    Comparison::Equal => a == b,
                    Comparison::NotEqual => a != b,
                    Comparison::Less => a < b,
                    Comparison::Greater => a > b,
                    Comparison::LessOrEqual => a <= b,
                    Comparison::GreaterOrEqual => a >= b,
                }
            }
            Condition::And(a, b) => a.holds(draft) && b.holds(draft),
            Condition::Or(a, b) => a.holds(draft) || b.holds(draft),
        }
    }
}

impl Statement {
    /// Whether one of the actions is DEL.
    pub fn deletes(&self) -> bool {
        self.actions.contains(&Action::Delete)
    }

    /// Whether one of the actions is CUT.
    pub fn cuts(&self) -> bool {
        self.actions.contains(&Action::Cut)
    }

    /// Makes the parameter changes, one after the other (in `P3=P3-20, P4=P3` the
    /// second sees the new P3); DEL and CUT are left to the caller.
    pub fn apply(&self, draft: &mut Draft) {
        self.actions.iter().for_each(|action| match action {
            Action::Set(n, expr) => {
                let value = expr.value(draft);
                draft.set(*n, value);
            }
            Action::Colour(value) => draft.set_colour(*value),
            Action::Delete | Action::Cut => {}
        });
    }
}

/// A word, number or sign of a statement.
#[derive(Debug, Clone, PartialEq)]
enum Token {
    Number(f32),
    Param(usize),
    /// In upper case.
    Word(String),
    /// One of [`SYMBOLS`], a comma or a semicolon.
    Symbol(&'static str),
}

/// The signs of a statement, a longer one before the one it starts with.
const SYMBOLS: [&str; 15] = ["<>", "<=", ">=", "=", "<", ">", "~", "{", "}", "+", "-", "*", "/", "(", ")"];

/// The most tokens a statement may have: reading and evaluating it calls
/// itself at most that deep.
const MAX_TOKENS: usize = 400;

/// The tokens of `text`, or `None` if a character in it starts none or there
/// are more than [`MAX_TOKENS`]. P and a number that is no parameter is a word.
fn tokens(text: &str) -> Option<Vec<Token>> {
    let mut out = Vec::new();
    let mut rest = text.trim_start();
    while !rest.is_empty() {
        if out.len() == MAX_TOKENS {
            return None;
        }
        let token;
        if let Some(sym) = SYMBOLS.iter().find(|s| rest.starts_with(**s)) {
            token = Token::Symbol(sym);
            rest = &rest[sym.len()..];
        } else if rest.starts_with([',', ';']) {
            token = Token::Symbol(if rest.starts_with(',') { "," } else { ";" });
            rest = &rest[1..];
        } else {
            let end = rest.find(|c: char| !(c.is_ascii_alphanumeric() || c == '.')).unwrap_or(rest.len());
            if end == 0 {
                return None;
            }
            let word = &rest[..end];
            rest = &rest[end..];
            let upper = word.to_ascii_uppercase();
            token = match (upper.strip_prefix('P').map(str::parse::<usize>), number(word)) {
                (_, Some(n)) => Token::Number(n),
                (Some(Ok(n)), _) if (1..=MAX_PARAM).contains(&n) => Token::Param(n),
                _ => Token::Word(upper),
            };
        }
        out.push(token);
        rest = rest.trim_start();
    }
    Some(out)
}

/// A recursive-descent reader over the tokens of one statement.
struct Reader {
    tokens: Vec<Token>,
    /// How many tokens have been read.
    at: usize,
}

impl Reader {
    /// The next token, left to be read.
    fn peek(&self) -> Option<&Token> {
        self.tokens.get(self.at)
    }

    /// Reads the next token; `None` at the end.
    fn next(&mut self) -> Option<Token> {
        let token = self.tokens.get(self.at).cloned();
        self.at += 1;
        token
    }

    /// Reads the next token if it is `symbol`; whether it was.
    fn eat_symbol(&mut self, symbol: &str) -> bool {
        let found = matches!(self.peek(), Some(Token::Symbol(s)) if *s == symbol);
        self.at += usize::from(found);
        found
    }

    /// Reads the next token if it is the upper-case `word`; whether it was.
    fn eat_word(&mut self, word: &str) -> bool {
        let found = matches!(self.peek(), Some(Token::Word(w)) if w == word);
        self.at += usize::from(found);
        found
    }

    /// Reads comparisons joined by AND and OR from left to right, as the engine
    /// reads them: `A OR B AND C` is `(A OR B) AND C`. `None` if there is none or
    /// one is faulty.
    fn condition(&mut self) -> Option<Condition> {
        let mut left = self.comparison()?;
        loop {
            left = if self.eat_word("AND") {
                Condition::And(Box::new(left), Box::new(self.comparison()?))
            } else if self.eat_word("OR") {
                Condition::Or(Box::new(left), Box::new(self.comparison()?))
            } else {
                return Some(left);
            };
        }
    }

    /// Reads two expressions with a comparison between them, or a condition in
    /// brackets; `None` if neither comes next.
    fn comparison(&mut self) -> Option<Condition> {
        let start = self.at;
        if self.eat_symbol("(") {
            if let Some(inner) = self.condition().filter(|_| self.eat_symbol(")")) {
                return Some(inner);
            }
            self.at = start;
        }
        let left = self.expr()?;
        let op = match self.next()? {
            Token::Symbol("=") => Comparison::Equal,
            Token::Symbol("<>" | "~") => Comparison::NotEqual,
            Token::Symbol("<") => Comparison::Less,
            Token::Symbol(">") => Comparison::Greater,
            Token::Symbol("<=" | "{") => Comparison::LessOrEqual,
            Token::Symbol(">=" | "}") => Comparison::GreaterOrEqual,
            _ => return None,
        };
        Some(Condition::Compare(left, op, self.expr()?))
    }

    /// Reads arithmetic from left to right, as the engine evaluates it:
    /// P3+P4*2 is (P3+P4)*2. `None` if there is none or it is faulty.
    fn expr(&mut self) -> Option<Expr> {
        let mut left = self.operand()?;
        loop {
            let op = [("+", Arithmetic::Add), ("-", Arithmetic::Subtract), ("*", Arithmetic::Multiply), ("/", Arithmetic::Divide)]
                .into_iter()
                .find(|(symbol, _)| self.eat_symbol(symbol))
                .map(|(_, op)| op);
            let Some(op) = op else { return Some(left) };
            left = Expr::Binary(Box::new(left), op, Box::new(self.operand()?));
        }
    }

    /// Reads a number, also with a minus sign, a parameter, `MOD(x, y)` or an
    /// expression in brackets; `None` if none of these comes next.
    fn operand(&mut self) -> Option<Expr> {
        match self.next()? {
            Token::Number(n) => Some(Expr::Number(n)),
            Token::Param(n) => Some(Expr::Param(n)),
            Token::Symbol("-") => match self.next()? {
                Token::Number(n) => Some(Expr::Number(-n)),
                _ => None,
            },
            Token::Word(w) if w == "MOD" => {
                if !self.eat_symbol("(") {
                    return None;
                }
                let value = self.expr()?;
                if !self.eat_symbol(",") {
                    return None;
                }
                let divisor = self.expr()?;
                self.eat_symbol(")").then(|| Expr::Modulo(Box::new(value), Box::new(divisor)))
            }
            Token::Symbol("(") => {
                let inner = self.expr()?;
                self.eat_symbol(")").then_some(inner)
            }
            _ => None,
        }
    }

    /// Reads `Pn=x`, DEL, CUT, BLA, `RGB n` or `GRA n`; `None` if none of these
    /// comes next.
    fn action(&mut self) -> Option<Action> {
        match self.next()? {
            Token::Param(n) => self.eat_symbol("=").then(|| self.expr().map(|e| Action::Set(n, e))).flatten(),
            Token::Word(w) => match w.as_str() {
                "DEL" => Some(Action::Delete),
                "CUT" => Some(Action::Cut),
                "BLA" => Some(Action::Colour(0.0)),
                "RGB" | "GRA" => match self.next()? {
                    Token::Number(n) => Some(Action::Colour(n)),
                    _ => None,
                },
                _ => None,
            },
            _ => None,
        }
    }
}

/// Reads `IF … THEN …` (`;` may stand for THEN) in upper or lower case; `None`
/// if `line` is not one, or is faulty anywhere.
pub fn parse(line: &str) -> Option<Statement> {
    let tokens = tokens(line)?;
    let mut reader = Reader { tokens, at: 0 };
    if !reader.eat_word("IF") {
        return None;
    }
    let condition = reader.condition()?;
    if !(reader.eat_word("THEN") || reader.eat_symbol(";")) {
        return None;
    }
    let mut actions = vec![reader.action()?];
    while reader.eat_symbol(",") {
        actions.push(reader.action()?);
    }
    (reader.at == reader.tokens.len()).then_some(Statement { condition, actions })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn note() -> Draft {
        Draft::new(&[1.0, 2.0, 120.0, 6.0, 10.0, 0.0, 0.5, 0.0, 1.0])
    }

    #[test]
    fn the_help_examples_parse() {
        assert!(parse("IF P3 > 100 THEN P3=P3-20").is_some());
        assert!(parse("IF P3 > 100 ; P3=p3-20").is_some());
        assert!(parse("IF P3 > 100 AND (P1=9 OR P1=18) THEN CUT").is_some());
        assert!(parse("IF (P1=1 AND P2<4) OR (P1=2 AND P2>=6) THEN DEL").is_some());
        let s = parse("IF(P1=1 AND P2>3 AND MOD(P9,10) <> 0) OR (P1=1 AND P2=1 AND P3>100) THEN P11=5, P6=6").unwrap();
        assert_eq!(s.actions.len(), 2);
        assert!(parse("IF P3 > 100").is_none());
        assert!(parse("NOTE 1").is_none());
    }

    #[test]
    fn statements_too_long_or_with_words_for_numbers_are_refused() {
        let nested = |n: usize| format!("IF {}P3{}=1 THEN DEL", "(".repeat(n), ")".repeat(n));
        assert!(parse(&nested(150)).is_some_and(|s| !s.condition.holds(&note())));
        assert!(parse(&nested(100_000)).is_none());
        assert!(parse(&format!("IF P3={}1 THEN DEL", "1+".repeat(100_000))).is_none());
        assert!(["NAN", "INF", "1E3"].iter().all(|n| parse(&format!("IF P3={n} THEN DEL")).is_none()));
    }

    #[test]
    fn conditions_and_changes_apply_per_item() {
        let mut d = note();
        let s = parse("IF P1=1 AND P2<4 AND MOD(P9,10) ~ 0 THEN P3=P3-20, P11=5, RGB 990000").unwrap();
        assert!(s.condition.holds(&d));
        s.apply(&mut d);
        assert_eq!((d.get(3), d.get(11), d.get(26)), (100.0, 5.0, 990000.0));
        assert!(!parse("IF P3 { 50 THEN DEL").unwrap().condition.holds(&d) || d.get(3) <= 50.0);
    }

    #[test]
    fn and_and_or_read_left_to_right() {
        let s = parse("IF P3=120 OR P1=2 AND P2=5 THEN DEL").unwrap();
        assert!(!s.condition.holds(&note()));
        let t = parse("IF P3=120 OR (P1=2 AND P2=5) THEN DEL").unwrap();
        assert!(t.condition.holds(&note()));
    }

    #[test]
    fn deleting_and_cutting_are_told_apart() {
        let flags = |line: &str| parse(line).map(|s| (s.deletes(), s.cuts()));
        assert_eq!(flags("IF P1=1 THEN DEL"), Some((true, false)));
        assert_eq!(flags("IF P1=1 THEN CUT"), Some((false, true)));
        assert_eq!(flags("IF P1=1 THEN P3=-5, BLA"), Some((false, false)));
    }

    #[test]
    fn faulty_statements_are_none() {
        let faulty = ["IF P1=1 THEN P3=", "IF P46=1 THEN DEL", "IF P1=1 THEN DEL X", "IF (P1=1 THEN DEL", "IF P1 THEN DEL", "IF P1=$ THEN DEL"];
        assert!(faulty.iter().all(|line| parse(line).is_none()), "{faulty:?}");
    }

    #[test]
    fn arithmetic_reads_left_to_right() {
        let value = |text: &str| Reader { tokens: tokens(text).unwrap(), at: 0 }.expr().map(|e| e.value(&note()));
        assert_eq!(value("P3+P4*2"), Some(252.0));
        assert_eq!(value("P3+(P4*2)"), Some(132.0));
        assert_eq!(value("MOD(0-P3,100)"), Some(-20.0));
        assert_eq!(value("MOD(P3)"), None);
    }
}

//! Command-line front end of the SCORE renderer.

use std::io::{self, Write};
use std::path::PathBuf;
use std::process::ExitCode;

use score_format::MusFile;
use score_render::svg::{to_svg, SvgOptions, Viewport};
use score_render::{render, Colour, DisplayList, Document, Medium, Options, Point, ShapeKind};

const USAGE: &str = "usage: score-cli render <in.mus> [-o <out.svg>] [--fit] [--stroke <units>] [--print] [--no-staff-numbers]
       score-cli dump <in.mus> [-o <out.txt>] [--print] [--no-staff-numbers]

  render               draw the page as SVG (page coordinates, y flipped)
  dump                 list the display list, one shape or text run per line
  -o <path>            write here instead of standard output
  --fit                crop to the drawing instead of showing the whole paper
  --stroke <units>     width of the default pen in engine units (default: 1/150 inch)
  --print              leave out screen aids (staff numbers, invisible items)
  --no-staff-numbers   leave out the staff numbers only";

/// Margin around the drawing for `--fit`: an eighth of an inch.
const FIT_MARGIN: i32 = 500;

/// What to write about the page.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
enum Command {
    /// The page as SVG.
    #[default]
    Render,
    /// The display list as text.
    Dump,
}

/// The command line, read.
#[derive(Debug)]
struct Args {
    command: Command,
    input: PathBuf,
    /// Where to write; standard output if `None`.
    output: Option<PathBuf>,
    options: Options,
    /// Crop to the drawing instead of showing the whole paper.
    fit: bool,
    /// Width of the default pen in engine units; the renderer's own if `None`.
    stroke: Option<f64>,
}

/// Reads the arguments after the program's name; an error says what is wrong
/// with them. The last of an option given twice counts.
fn parse(args: &[String]) -> Result<Args, String> {
    let (command, rest) = args.split_first().ok_or(USAGE)?;
    let mut parsed = Args {
        command: match command.as_str() {
            "render" => Command::Render,
            "dump" => Command::Dump,
            other => return Err(format!("unknown command {other:?}\n{USAGE}")),
        },
        input: PathBuf::new(),
        output: None,
        options: Options::default(),
        fit: false,
        stroke: None,
    };
    let mut input = None;
    let mut words = rest.iter();
    while let Some(word) = words.next() {
        match word.as_str() {
            "-o" => parsed.output = Some(words.next().ok_or("-o needs a path")?.into()),
            "--fit" => parsed.fit = true,
            "--stroke" => {
                let value = words.next().ok_or("--stroke needs a width")?;
                parsed.stroke = Some(value.parse().map_err(|_| format!("bad stroke width {value:?}"))?);
            }
            "--print" => parsed.options.medium = Medium::Print,
            "--no-staff-numbers" => parsed.options.staff_numbers = false,
            flag if flag.starts_with('-') => return Err(format!("unknown option {flag}\n{USAGE}")),
            path if input.is_none() => input = Some(PathBuf::from(path)),
            extra => return Err(format!("unexpected argument {extra:?}\n{USAGE}")),
        }
    }
    parsed.input = input.ok_or(USAGE)?;
    Ok(parsed)
}

/// The page as SVG, cropped to the drawing if `args` asks for it and there is
/// one.
fn svg(list: &DisplayList, doc: &Document<'_>, args: &Args) -> String {
    let paper = Viewport::paper(doc.page.paper);
    let view = if args.fit { Viewport::around(list, FIT_MARGIN).unwrap_or(paper) } else { paper };
    let mut options = SvgOptions::new(view);
    options.stroke_width = args.stroke.unwrap_or(options.stroke_width);
    to_svg(list, &options)
}

/// `#rrggbb`.
fn hex(colour: Colour) -> String {
    format!("#{:02x}{:02x}{:02x}", colour.r, colour.g, colour.b)
}

/// `x,y x,y …` in engine units.
fn points(path: &[Point]) -> String {
    path.iter().map(|p| format!("{},{}", p.x, p.y)).collect::<Vec<_>>().join(" ")
}

/// The index of the item that drew an element, `-` if none did.
fn item_label(source: Option<score_render::ItemId>) -> String {
    source.map_or_else(|| "-".to_string(), |id| id.0.to_string())
}

/// ` opacity=share`, or nothing for an opaque element.
fn opacity(share: f32) -> String {
    if share < 1.0 {
        format!(" opacity={share}")
    } else {
        String::new()
    }
}

/// One line per shape (`S` stroke, `F` fill, sub-paths separated by `|`), then
/// one per text run (`T`), each in drawing order.
fn dump(list: &DisplayList) -> String {
    let shapes = list.shapes.iter().map(|s| {
        let kind = match s.kind {
            ShapeKind::Stroke => 'S',
            ShapeKind::Fill => 'F',
        };
        let paths = s.paths.iter().map(|p| points(p)).collect::<Vec<_>>().join(" | ");
        let width = if s.width != 0.0 { format!(" w={}", s.width) } else { String::new() };
        format!("{kind} item={} {}{}{width} {paths}\n", item_label(s.source), hex(s.colour), opacity(s.opacity))
    });
    let texts = list.texts.iter().map(|t| {
        let strings = t.strings.iter().map(|s| format!("{},{} {:?}", s.origin.x, s.origin.y, s.text));
        format!(
            "T item={} {}{} {:?} h={} w={} esc={} weight={}{} {}\n",
            item_label(t.source),
            hex(t.colour),
            opacity(t.opacity),
            t.font,
            t.height,
            t.width,
            t.escapement,
            t.weight,
            if t.outline { " outline" } else { "" },
            strings.collect::<Vec<_>>().join(" ")
        )
    });
    shapes.chain(texts).collect()
}

/// Draws the file and writes the result; an error names the file that cannot be
/// read or written.
fn run(args: &Args) -> Result<(), String> {
    let bytes = std::fs::read(&args.input).map_err(|e| format!("{}: {e}", args.input.display()))?;
    let file = MusFile::parse(&bytes).map_err(|e| format!("{}: {e}", args.input.display()))?;
    let doc = Document::with_options(&file, args.options);
    let list = render(&doc);
    let text = match args.command {
        Command::Render => svg(&list, &doc, args),
        Command::Dump => dump(&list),
    };
    match &args.output {
        Some(path) => std::fs::write(path, text).map_err(|e| format!("{}: {e}", path.display())),
        None => written(io::stdout().write_all(text.as_bytes())).map_err(|e| format!("standard output: {e}")),
    }
}

/// `result`, a reader that has seen enough (`| head`) being no error.
fn written(result: io::Result<()>) -> io::Result<()> {
    result.or_else(|e| if e.kind() == io::ErrorKind::BrokenPipe { Ok(()) } else { Err(e) })
}

/// Does what the command line asks; on an error, prints it and fails.
fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match parse(&args).and_then(|parsed| run(&parsed)) {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            eprintln!("{message}");
            ExitCode::FAILURE
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use score_format::Item;

    fn parsed(line: &str) -> Result<Args, String> {
        parse(&line.split_whitespace().map(str::to_owned).collect::<Vec<_>>())
    }

    #[test]
    fn arguments_are_read_in_any_order() {
        let args = parsed("dump --print in.mus --stroke 2.5 -o out.txt --fit").unwrap();
        assert_eq!((args.command, args.input, args.output), (Command::Dump, PathBuf::from("in.mus"), Some(PathBuf::from("out.txt"))));
        assert_eq!((args.options.medium, args.stroke, args.fit), (Medium::Print, Some(2.5), true));
    }

    #[test]
    fn faulty_arguments_are_errors() {
        let faulty = ["", "render", "draw in.mus", "render in.mus -o", "render in.mus --stroke wide", "render in.mus --big", "render a.mus b.mus"];
        assert!(faulty.iter().all(|line| parsed(line).is_err()), "{faulty:?}");
    }

    #[test]
    fn a_reader_may_stop_early() {
        assert!(written(Err(io::ErrorKind::BrokenPipe.into())).is_ok());
        assert!(written(Err(io::ErrorKind::StorageFull.into())).is_err());
    }

    #[test]
    fn elements_are_listed_with_what_sets_them_apart() {
        assert_eq!(hex(Colour { r: 0, g: 10, b: 255 }), "#000aff");
        assert_eq!((opacity(1.0), opacity(0.5)), (String::new(), " opacity=0.5".to_owned()));
        assert_eq!((item_label(None), item_label(Some(score_render::ItemId(7)))), ("-".to_owned(), "7".to_owned()));
        assert_eq!(points(&[Point { x: 1, y: -2 }, Point { x: 3, y: 4 }]), "1,-2 3,4");
    }

    #[test]
    fn a_page_is_dumped_line_by_line_and_drawn_as_svg() {
        let file = MusFile { items: vec![Item::from_values(&[8.0, 1.0, 0.0])], ..MusFile::empty() };
        let doc = Document::new(&file);
        let list = render(&doc);
        assert_eq!(dump(&list).lines().count(), list.shapes.len() + list.texts.len());
        let (whole, fitted) = (parsed("render in.mus").unwrap(), parsed("render in.mus --fit").unwrap());
        assert!(svg(&list, &doc, &whole).starts_with("<svg"));
        assert_ne!(svg(&list, &doc, &whole), svg(&list, &doc, &fitted));
        assert_eq!(svg(&DisplayList::default(), &doc, &whole), svg(&DisplayList::default(), &doc, &fitted), "nothing to fit to");
    }
}

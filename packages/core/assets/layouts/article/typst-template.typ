// mdbase Writer's article layout, as a Quarto Typst format extension: the
// same parameters as Quarto's default `article` template, Writer's look.
// It uses only Typst and the definitions Quarto provides, so it renders the
// same in Writer and with `quarto render`.
#let article(
  title: none,
  subtitle: none,
  authors: none,
  keywords: (),
  date: none,
  abstract-title: none,
  abstract: none,
  thanks: none,
  cols: 1,
  lang: "en",
  region: none,
  font: none,
  fontsize: 11pt,
  title-size: 1.5em,
  subtitle-size: 1.15em,
  mathfont: none,
  codefont: none,
  linestretch: 1,
  sectionnumbering: none,
  linkcolor: none,
  citecolor: none,
  filecolor: none,
  toc: false,
  toc_title: none,
  toc_depth: none,
  toc_indent: 1.5em,
  lof: false,
  lof-title: none,
  lot: false,
  lot-title: none,
  doc,
) = {
  set document(title: title, keywords: keywords)
  set document(
    author: authors.map(author => content-to-string(author.name)).join(", ", last: " & "),
  ) if authors != none and authors != ()
  set text(lang: lang, region: region, size: fontsize, hyphenate: true)
  set text(font: if font != none { font } else { "Libertinus Serif" })
  set par(justify: true, leading: linestretch * 0.62em, spacing: 0.62em, first-line-indent: 1.2em)
  show math.equation: set text(font: mathfont) if mathfont != none
  show raw: set text(font: if codefont != none { codefont } else { "DejaVu Sans Mono" }, size: 0.86em)
  set heading(numbering: sectionnumbering)
  show heading: set block(above: 1.5em, below: 0.9em)
  show heading.where(level: 1): set text(size: 1.12em)
  show heading.where(level: 2): set text(size: 1em, style: "italic", weight: "regular")
  set footnote.entry(gap: 0.45em, clearance: 1.2em)
  show footnote.entry: set text(size: 0.88em)
  show footnote.entry: set par(first-line-indent: 0em, leading: 0.55em)
  show quote.where(block: true): it => pad(x: 1.6em, block(above: 1em, below: 1em, {
    set par(first-line-indent: 0em)
    set text(size: 0.95em)
    it.body
  }))
  show figure.caption: set text(size: 0.9em)
  show figure: set block(above: 1.4em, below: 1.4em)
  set table(inset: (x: 0.6em, y: 0.45em))
  show table.cell.where(y: 0): set text(weight: "bold")
  show link: set text(fill: rgb(content-to-string(linkcolor))) if linkcolor != none
  show ref: set text(fill: rgb(content-to-string(citecolor))) if citecolor != none

  {
    set align(center)
    set par(first-line-indent: 0em, justify: false)
    if title != none {
      block(below: if subtitle != none { 0.4em } else { 1em }, text(size: title-size, weight: "bold")[#title#if thanks != none {
        footnote(thanks, numbering: "*")
        counter(footnote).update(n => n - 1)
      }])
    }
    if subtitle != none { block(below: 1em, text(size: subtitle-size, subtitle)) }
    if authors != none {
      for a in authors {
        block(below: 0.3em)[#a.name]
        let affiliation = a.at("affiliation", default: none)
        if affiliation != none and affiliation != [] { block(below: 0.3em, text(size: 0.9em, style: "italic", affiliation)) }
        let email = a.at("email", default: none)
        if email != none and email != [] { block(below: 0.3em, text(size: 0.85em, email)) }
      }
    }
    if date != none { block(above: 0.8em, text(size: 0.9em, date)) }
  }
  if abstract != none {
    pad(x: 2.4em, top: 1.2em, bottom: 1.6em, {
      set text(size: 0.92em)
      set par(first-line-indent: 0em)
      [*#if abstract-title != none { abstract-title } else [Abstract].* #abstract]
    })
  }
  if keywords != none and keywords != () {
    pad(x: 2.4em, bottom: 1.2em, text(size: 0.9em)[#emph(keywords.join(", "))])
  }
  if toc {
    block(above: 0em, below: 2em, outline(title: if toc_title == none { auto } else { toc_title }, depth: toc_depth, indent: toc_indent))
  }
  if lof {
    block(above: 0em, below: 2em, outline(title: lof-title, target: figure.where(kind: "quarto-float-fig")))
  }
  if lot {
    block(above: 0em, below: 2em, outline(title: lot-title, target: figure.where(kind: "quarto-float-tbl")))
  }
  doc
}

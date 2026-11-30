// mdbase Writer's thesis layout, as a Quarto Typst format extension: a title
// page, roman-numbered front matter (abstract, contents), then
// arabic-numbered chapters that each open on a new page. Level-1 headings
// are chapters. The parameters are those of Quarto's `article` template, plus
// the names of chapters and appendices.
#let thesis(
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
  toc_indent: auto,
  lof: false,
  lof-title: none,
  lot: false,
  lot-title: none,
  supplement-chapter: [Chapter],
  supplement-appendix: [Appendix],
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
  show heading: set block(above: 1.5em, below: 0.9em)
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

  // Title page
  page(numbering: none, align(center + horizon, {
    set par(first-line-indent: 0em, justify: false)
    if title != none {
      block(below: 1em, text(size: 2em, weight: "bold")[#title#if thanks != none {
        footnote(thanks, numbering: "*")
        counter(footnote).update(n => n - 1)
      }])
    }
    if subtitle != none { block(below: 2em, text(size: 1.3em, subtitle)) }
    if authors != none {
      for a in authors {
        block(below: 0.3em, text(size: 1.15em, a.name))
        let affiliation = a.at("affiliation", default: none)
        if affiliation != none and affiliation != [] { block(below: 0.3em, text(style: "italic", affiliation)) }
      }
    }
    if date != none { block(above: 2em, date) }
  }))

  // Front matter
  set page(numbering: "i")
  counter(page).update(1)
  if abstract != none {
    heading(level: 1, numbering: none, outlined: false, if abstract-title != none { abstract-title } else [Abstract])
    abstract
    if keywords != none and keywords != () {
      v(1em)
      emph(keywords.join(", "))
    }
    pagebreak(weak: true)
  }
  if toc {
    outline(title: if toc_title == none { auto } else { toc_title }, depth: toc_depth, indent: toc_indent)
    pagebreak(weak: true)
  }
  if lof {
    outline(title: lof-title, target: figure.where(kind: "quarto-float-fig"))
    pagebreak(weak: true)
  }
  if lot {
    outline(title: lot-title, target: figure.where(kind: "quarto-float-tbl"))
    pagebreak(weak: true)
  }

  // Main matter. Chapters after the `<appendices>` marker (Quarto's, for a
  // book's appendices; Writer's, for a `{.appendix}` heading) are lettered.
  set page(numbering: "1")
  counter(page).update(1)
  let in-appendix() = query(selector(<appendices>).before(here())).len() > 0
  set heading(numbering: (..n) => if in-appendix() { numbering("A.1.1.1.1", ..n) } else { numbering(sectionnumbering, ..n) }) if sectionnumbering != none
  set heading(numbering: none) if sectionnumbering == none
$if(crossref.chapters)$
  // Figures number within chapters. Writer gives each figure its number
  // explicitly; this is for Quarto's, along with the numbering.typ partial.
  set figure(numbering: n => numbering(if in-appendix() { "A.1" } else { "1.1" }, counter(heading).get().first(), n)) if sectionnumbering != none
$endif$
  show heading.where(level: 1): it => {
    pagebreak(weak: true)
    set par(first-line-indent: 0em, justify: false)
    v(3em)
    if it.numbering != none {
      let name = if in-appendix() { supplement-appendix } else { supplement-chapter }
      block(below: 0.6em, text(size: 1em, weight: "regular", fill: luma(35%))[#name #counter(heading).display(it.numbering)])
    }
    block(below: 2em, text(size: 1.7em, weight: "bold", it.body))
  }
  show heading.where(level: 2): set text(size: 1.1em)
  // After the level-1 rule, which would otherwise swallow the label.
  show <appendices>: it => it + counter(heading).update(0)
  doc
}

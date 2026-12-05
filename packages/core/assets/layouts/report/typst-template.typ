// mdbase Writer's report layout, as a Quarto Typst format extension: a
// report or working paper with a title page, the contents on their own
// page, numbered sections and running heads. Libertinus Serif for the text,
// Libertinus Sans for headings. It uses only Typst and the definitions
// Quarto provides, so it renders the same in Writer and with
// `quarto render`.
#let report(
  title: none,
  subtitle: none,
  authors: (),
  date: none,
  abstract: none,
  abstract-title: [Abstract],
  keywords: (),
  paper: "a4",
  sectionnumbering: none,
  toc: false,
  toc-title: none,
  toc-depth: 2,
  lof: false,
  lof-title: none,
  lot: false,
  lot-title: none,
  doc,
) = {
  let sans = "Libertinus Sans"
  set document(title: title)
  set document(author: authors.map(a => content-to-string(a.name))) if authors.len() > 0
  set text(font: "Libertinus Serif", size: 11pt, hyphenate: true)
  set par(justify: true, leading: 0.7em, spacing: 1.1em)
  show raw: set text(font: "DejaVu Sans Mono", size: 0.86em)

  set heading(numbering: sectionnumbering)
  show heading: set text(font: sans, weight: "bold")
  show heading: set block(above: 1.6em, below: 0.9em)
  show heading.where(level: 1): set text(size: 1.35em)
  show heading.where(level: 2): set text(size: 1.12em)
  show heading.where(level: 3): set text(size: 1em)
  show figure.caption: set text(size: 0.9em)
  show figure.caption: it => [#text(font: sans, weight: "bold")[#it.supplement #context it.counter.display(it.numbering)#it.separator]#it.body]
  set table(stroke: (x, y) => (top: if y <= 1 { 0.6pt } else { 0pt }, bottom: 0.6pt))
  show outline.entry.where(level: 1): set text(font: sans, weight: "bold")

  // The title page: no running head or page number.
  page(paper: paper, margin: (x: 2.8cm, top: 5cm, bottom: 3cm), {
    set par(justify: false)
    text(font: sans, size: 2em, weight: "bold", title)
    if subtitle != none {
      v(0.6em)
      text(font: sans, size: 1.3em, subtitle)
    }
    v(2.5em)
    for a in authors {
      block(below: 0.9em, {
        text(size: 1.1em, a.name)
        let affiliation = a.at("affiliation", default: [])
        if affiliation != [] [\ #text(size: 0.95em, style: "italic", affiliation)]
        let email = a.at("email", default: [])
        if email != [] [\ #text(size: 0.9em, email)]
      })
    }
    if date != none {
      v(1.5em)
      text(font: sans, date)
    }
    if abstract != none {
      v(1fr)
      block(width: 100%, {
        set par(justify: true)
        text(font: sans, weight: "bold", abstract-title)
        parbreak()
        abstract
        if keywords.len() > 0 {
          parbreak()
          text(size: 0.9em)[#emph(keywords.join(", "))]
        }
      })
    }
  })

  set page(
    paper: paper,
    margin: (x: 2.8cm, top: 3cm, bottom: 3cm),
    numbering: "1",
    header: context {
      set text(font: sans, size: 0.8em, fill: luma(35%))
      title
      h(1fr)
      // The section that starts on this page, or the one it continues.
      let page = here().page()
      let sections = query(heading.where(level: 1, outlined: true))
      let starting = sections.filter(h => h.location().page() == page)
      let before = sections.filter(h => h.location().page() < page)
      if starting.len() > 0 { starting.first().body } else if before.len() > 0 { before.last().body }
    },
    footer: context align(center, text(font: sans, size: 0.85em, counter(page).display())),
  )
  counter(page).update(1)

  if toc or lof or lot {
    if toc { outline(title: if toc-title == none { auto } else { toc-title }, depth: toc-depth) }
    if lof { outline(title: lof-title, target: figure.where(kind: "quarto-float-fig")) }
    if lot { outline(title: lot-title, target: figure.where(kind: "quarto-float-tbl")) }
    pagebreak()
  }
  doc
}

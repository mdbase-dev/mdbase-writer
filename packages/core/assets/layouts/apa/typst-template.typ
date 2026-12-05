// mdbase Writer's APA layout, as a Quarto Typst format extension: a
// manuscript set as the Publication Manual of the American Psychological
// Association (7th edition) asks. Times-like 12pt type, double spacing,
// one-inch margins, a title page, the abstract on its own page, unnumbered
// headings at APA's five levels, and figure and table numbers above their
// titles. It uses only Typst and the definitions Quarto provides, so it
// renders the same in Writer and with `quarto render`.
#let apa(
  title: none,
  subtitle: none,
  // The running head of a professional paper; the title when not given.
  short-title: none,
  // ((name: […], affiliations: (1, …)), …)
  authors: (),
  // ([…], …), numbered from 1 in order.
  affiliations: (),
  author-note: none,
  abstract: none,
  abstract-title: [Abstract],
  keywords: (),
  // "man" (a professional paper) or "stu" (a student paper).
  mode: "man",
  course: none,
  professor: none,
  due-date: none,
  paper: "us-letter",
  lang: "en",
  region: none,
  doc,
) = {
  let student = mode == "stu"
  let running-head = if short-title != none { short-title } else { title }

  set document(title: title)
  set text(font: "TeX Gyre Termes", size: 12pt, lang: lang, region: region, hyphenate: false)
  // Double spacing: a baseline every 24pt.
  set text(top-edge: 0.8em, bottom-edge: -0.2em)
  set par(leading: 1em, spacing: 1em, first-line-indent: (amount: 0.5in, all: true), justify: false)
  set page(
    paper: paper,
    margin: 1in,
    header: context {
      set text(12pt)
      if not student and running-head != none { upper(running-head) }
      h(1fr)
      counter(page).display()
    },
  )

  // APA's heading levels: no numbers.
  set heading(numbering: none)
  show heading: it => block(above: 1em, below: 1em, sticky: true, width: 100%, {
    set text(12pt, weight: "bold")
    set par(first-line-indent: 0em)
    if it.level == 1 { align(center, it.body) }
    else if it.level == 2 { it.body }
    else if it.level == 3 { emph(it.body) }
    else if it.level == 4 [#h(0.5in)#it.body.]
    else [#h(0.5in)#emph(it.body).]
  })

  // Figures and tables: the number in bold, the title in italics on the
  // line below, both above the figure.
  show figure: set block(breakable: true, above: 2em, below: 2em)
  set figure.caption(position: top)
  show figure.caption: it => align(start, {
    set par(first-line-indent: 0em)
    strong[#it.supplement #context it.counter.display(it.numbering)]
    linebreak()
    emph(it.body)
  })
  set table(stroke: none)
  show table: set par(first-line-indent: 0em)
  show raw: set text(font: "TeX Gyre Cursor")
  show quote.where(block: true): set pad(left: 0.5in)
  set footnote.entry(clearance: 1em)
  show footnote.entry: set text(10pt)

  let centered(body) = align(center, block(width: 100%, {
    set par(first-line-indent: 0em)
    body
  }))

  // The title page.
  v(3em)
  centered({
    strong(title)
    if subtitle != none [\ #strong(subtitle)]
    v(2em)
    authors.map(a => [#a.name#if affiliations.len() > 1 { super(a.affiliations.map(str).join(",")) }]).join(", ", last: if authors.len() > 2 [, and ] else [ and ])
    linebreak()
    for (i, affiliation) in affiliations.enumerate() {
      if affiliations.len() > 1 { super(str(i + 1)) }
      affiliation
      linebreak()
    }
    if student {
      if course != none [#course \ ]
      if professor != none [#professor \ ]
      if due-date != none [#due-date \ ]
    }
  })
  if not student and author-note != none {
    place(bottom, block(width: 100%, {
      centered(strong[Author Note])
      author-note
    }))
  }
  pagebreak()

  // The abstract, on its own page.
  if abstract != none or keywords.len() > 0 {
    if abstract != none {
      centered(strong(abstract-title))
      par(first-line-indent: 0em, abstract)
    }
    if keywords.len() > 0 {
      par[#emph[Keywords:] #keywords.join(", ")]
    }
    pagebreak()
  }

  // The text begins under the title again.
  centered(strong[#title#if subtitle != none [: #subtitle]])
  doc
}

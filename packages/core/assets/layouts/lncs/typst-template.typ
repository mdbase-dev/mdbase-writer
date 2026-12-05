// mdbase Writer's LNCS layout, as a Quarto Typst format extension: the
// style of Springer's Lecture Notes in Computer Science (llncs.cls).
//
// Adapted from fine-lncs 0.6.5 (https://github.com/Jozott00/typst-fine-lncs),
// Copyright (c) 2025 Johannes Zottele, MIT License: its page, heading,
// caption and title-block styling, with Quarto's author and affiliation
// fields and without its theorem environments (Writer and Quarto draw those).
// Its licence is in LICENSE-fine-lncs.txt beside this file.
#let lncs(
  title: none,
  subtitle: none,
  // Shown in the header of odd pages instead of the title.
  running-title: none,
  thanks: none,
  // ((name: "…", affiliations: (1, 2), orcid: "…"), …)
  authors: (),
  // ((name: […], address: ([…], …)), …), numbered from 1 in order.
  affiliations: (),
  emails: (),
  abstract: none,
  keywords: (),
  lang: "en",
  paper: "us-letter",
  sectionnumbering: none,
  doc,
) = {
  let par-indent = 15pt
  let par-spacing = 0.4em

  set document(author: authors.map(a => a.name), title: title)
  set text(font: "New Computer Modern", lang: lang, size: 10pt)
  set par(leading: 0.5em, spacing: par-spacing)

  // LNCS running heads: the abbreviated given names and the family name.
  let running-author = {
    let names = authors.map(a => {
      let parts = a.name.split(" ")
      [#parts.slice(0, -1).map(p => p.split("-").map(w => w.at(0) + ".").join("-")).join(" ") #parts.last()]
    })
    if names.len() < 3 { names.join(" and ") } else [#names.first() et al.]
  }

  set page(
    paper: paper,
    margin: (left: 47.5mm, right: 44mm, top: 50mm, bottom: 45mm),
    header-ascent: 3em,
    footer-descent: 3em,
    header: context {
      let n = counter(page).get().first()
      if n == 1 { return [] }
      set text(9pt)
      if calc.odd(n) {
        align(right)[#if running-title != none { running-title } else { title } #h(1cm) #n]
      } else {
        align(left)[#n #h(1cm) #running-author]
      }
    },
  )

  set heading(numbering: sectionnumbering)
  show heading: it => if it.numbering == none { it } else {
    block(counter(heading).display(it.numbering) + h(4.5mm) + it.body)
  }
  show heading.where(level: 1): set block(above: 18pt, below: 16pt)
  show heading.where(level: 2): set block(above: 18pt, below: 8pt)
  show heading: it => {
    if it.level == 1 {
      set text(12pt, weight: "bold")
      it
    } else if it.level == 2 {
      set text(10pt, weight: "bold")
      it
    } else if it.level == 3 {
      // Run-in headings from the third level on.
      set text(10pt, weight: "bold")
      box(it.body) + h(0.6em)
    } else {
      set text(10pt, weight: "regular", style: "italic")
      box(it.body) + h(0.6em)
    }
  }

  set super(size: 8pt)
  show footnote.entry: set text(9pt)
  set footnote.entry(separator: line(length: 57pt, stroke: 0.5pt), indent: 1mm)

  show figure.caption: set text(9pt)
  show figure: set block(above: 2em, below: 2em)
  set figure(gap: 4.5mm)

  set table(stroke: none, inset: (x: 0.7mm, y: 0.74mm))
  show table: set text(9pt)
  show math.equation.where(block: true): set block(above: 1em, below: 1em)
  show raw: set text(font: "New Computer Modern Mono")

  // The title block.
  v(-9mm)
  align(center, block(text(weight: "bold", 14pt)[#title#if thanks != none { footnote(numbering: _ => [⋆], thanks) }]))
  if subtitle != none {
    v(1mm)
    align(center, text(12pt, weight: "bold", subtitle))
  }
  v(8mm)
  {
    set align(center)
    authors.map(a => {
      let marks = a.affiliations.map(str).join(",")
      let orcid = if a.at("orcid", default: none) != none { [[#a.orcid]] } else { [] }
      [#a.name#super[#marks#orcid]]
    }).join(", ", last: " and ")
    v(3.5mm)
    set text(9pt)
    for (i, aff) in affiliations.enumerate() {
      [#super[#(i + 1)] #aff.name#if aff.address.len() > 0 [, #aff.address.join(", ")] \ ]
    }
    if emails.len() > 0 {
      text(font: "New Computer Modern Mono", 9pt, emails.join(", "))
    }
    if abstract != none or keywords.len() > 0 {
      v(10.7mm)
      block(width: 104mm, {
        set align(left)
        set par(justify: true)
        if abstract != none [*Abstract.* #abstract]
        if keywords.len() > 0 {
          if abstract != none { v(4.5mm) }
          [*Keywords:* #keywords.join([ #sym.dot.c ])]
        }
      })
    }
  }
  v(18pt)

  set par(justify: true, first-line-indent: par-indent)
  doc
}

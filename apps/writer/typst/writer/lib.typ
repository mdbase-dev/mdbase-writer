// Imported by every generated file. Layout belongs in templates.
#import "/vendor/mitex/lib.typ": mi, mitex

#let missing(key) = text(fill: rgb("#b42318"), weight: "bold")[?#key]

#let missing-image(target) = block(
  width: 100%,
  inset: 1em,
  stroke: (paint: rgb("#b42318"), dash: "dashed"),
  radius: 3pt,
  align(center, text(fill: rgb("#b42318"), size: 0.9em)[Missing image: #raw(target)]),
)

// Shown in place of a raw Typst block that failed to compile, so one broken
// block cannot take the rest of the document with it.
#let broken-block(message) = block(
  width: 100%,
  inset: 0.8em,
  stroke: (paint: rgb("#b42318"), dash: "dashed"),
  radius: 3pt,
  text(fill: rgb("#b42318"), size: 0.85em)[Typst block not rendered: #message],
)

// Bibliography entries are pre-formatted by citeproc.
#let bibliography-list(title: [Bibliography], hanging: true, entries) = {
  heading(numbering: none, title)
  set par(first-line-indent: 0em, hanging-indent: if hanging { 1.6em } else { 0em }, justify: false)
  set text(size: 0.95em)
  if entries.len() > 0 and type(entries.first()) == array {
    // Numeric styles (second-field-align): label column and entry column.
    set par(hanging-indent: 0em)
    grid(columns: (auto, 1fr), column-gutter: 0.8em, row-gutter: 0.7em, ..entries.flatten())
  } else {
    for e in entries { block(below: 0.7em, par(e)) }
  }
}

// The bibliography, when a record places it with `::: {#refs}`: the main
// file sets it before the body and `writer-references` shows it there.
#let writer-bibliography = state("writer-bibliography", none)
#let writer-references() = context writer-bibliography.final()

// ---------------------------------------------------------------------------
// Quarto-compatible definitions: the helpers Quarto's Typst definitions
// provide, so Quarto Typst templates written against them work in Writer.

#let content-to-string(content) = {
  if content.has("text") {
    content.text
  } else if content.has("children") {
    content.children.map(content-to-string).join("")
  } else if content.has("body") {
    content-to-string(content.body)
  } else if content == [ ] {
    " "
  }
}

#let horizontalrule = line(start: (25%, 0%), end: (75%, 0%))

#let endnote(num, contents) = [
  #stack(dir: ltr, spacing: 3pt, super[#num], contents)
]

#let block_with_new_content(old_block, new_content) = {
  let fields = old_block.fields()
  let _ = fields.remove("body")
  if fields.at("below", default: none) != none {
    fields.below = fields.below.abs
  }
  block.with(..fields)(new_content)
}

#let empty(v) = {
  if type(v) == str {
    v.matches(regex("^\\s*$")).at(0, default: none) != none
  } else if type(v) == content {
    if v.at("text", default: none) != none {
      return empty(v.text)
    }
    for child in v.at("children", default: ()) {
      if not empty(child) {
        return false
      }
    }
    return true
  }
}

// ---------------------------------------------------------------------------
// Numbering, set by the main file through `writer-document`: within chapters
// (level-1 headings) or throughout, with Quarto's label styles per kind.

#let writer-numbering = state("writer-numbering", (chapters: false, patterns: (:), subref: "a"))
// Names of unnumbered environments in the document's language.
#let writer-terms = state("writer-terms", (proof: [Proof], remark: [Remark], solution: [Solution]))
// Set from the first `{.appendix}` heading on. A book layout letters the
// chapters after it, as Quarto's books do after their `<appendices>` marker
// (which `writer-appendix-start` also places); an article does not.
#let writer-appendix = state("appendix-state", none)
#let writer-in-appendix(loc: none) = (if loc == none { writer-appendix.get() } else { writer-appendix.at(loc) }) != none

// The number of a target of `kind` ("2", or "1.2" within chapters), where
// `n` are its counter's values. `loc` reads the chapter at another location.
#let writer-format(kind, loc: none, ..n) = {
  let at(s) = if loc == none { s.get() } else { s.at(loc) }
  let config = at(writer-numbering)
  let number = numbering(config.patterns.at(kind, default: "1"), ..n)
  if not config.chapters { return number }
  let chapter = at(counter(heading)).at(0, default: 0)
  if chapter == 0 { return number }
  let prefix = if at(writer-appendix) != none { numbering("A", chapter) } else { str(chapter) }
  [#prefix.#number]
}
#let writer-number(kind) = (..n) => writer-format(kind, ..n)
#let writer-equation-number = (..n) => [(#writer-format("eq", ..n))]
#let writer-subfloat-number = (..n) => [(#numbering(writer-numbering.get().subref, n.pos().last()))]

// Starts the appendices.
#let writer-appendix-start(title: [Appendices]) = {
  writer-appendix.update(title)
  [#metadata("appendices") <appendices>]
}

// ---------------------------------------------------------------------------
// Quarto blocks: theorems, proofs, callouts, listings and subfigures.

#let writer-theorem-kinds = ("writer-thm", "writer-lem", "writer-cor", "writer-prp", "writer-cnj", "writer-def", "writer-exm", "writer-exr", "writer-sol", "writer-rem")
// Statements set in italics, as in LaTeX's plain theorem style.
#let writer-plain-kinds = ("writer-thm", "writer-lem", "writer-cor", "writer-prp", "writer-cnj")

#let writer-environment-block(body) = block(width: 100%, breakable: true, above: 1.2em, below: 1.2em, {
  set align(start)
  set par(first-line-indent: 0em)
  body
})

// A numbered theorem-like statement; `kind` is a writer-thm, writer-lem, … figure kind.
#let writer-theorem(kind, title: none, numbered: true, body) = figure(
  kind: kind,
  numbering: if numbered { writer-number(kind.slice(7)) } else { none },
  outlined: false,
  caption: title,
  body,
)

#let writer-render-theorem(it) = writer-environment-block({
  strong[#it.supplement#if it.numbering != none [ #it.counter.display(it.numbering)]#if it.caption != none [ (#it.caption.body)].]
  h(0.5em)
  if it.kind in writer-plain-kinds { emph(it.body) } else { it.body }
})

// An unnumbered environment: "proof", "remark" or "solution", named in the
// document's language.
#let writer-environment(name, title: none, qed: false, body) = writer-environment-block({
  let label = context writer-terms.get().at(name, default: name)
  emph[#label#if title != none [ (#title)].]
  h(0.5em)
  body
  if qed { box(width: 1fr, align(end, sym.square.stroked)) }
})

#let writer-callout-colors = (
  note: (rgb("#0758E5"), rgb("#dae6fb")),
  tip: (rgb("#00A047"), rgb("#ccf1e3")),
  warning: (rgb("#EB9113"), rgb("#fcefdc")),
  important: (rgb("#CC1914"), rgb("#f7dddc")),
  caution: (rgb("#FC5300"), rgb("#ffe5d0")),
)

#let writer-callout(type: "note", title: none, appearance: "default", body) = {
  let (accent, fill) = writer-callout-colors.at(type, default: writer-callout-colors.note)
  let minimal = appearance == "minimal"
  block(
    width: 100%,
    breakable: true,
    above: 1.2em,
    below: 1.2em,
    stroke: 0.5pt + accent,
    radius: 2pt,
    clip: true,
    {
      set align(start)
      set par(first-line-indent: 0em)
      if title != none and not minimal {
        block(width: 100%, inset: (x: 8pt, y: 6pt), fill: if appearance == "simple" { none } else { fill }, below: 0pt, strong(title))
      }
      block(width: 100%, inset: 8pt, above: 0pt, if title != none and minimal { [#strong(title) #h(0.4em)] + body } else { body })
    },
  )
}

// A callout is a figure, so a labelled one can be numbered and referred to;
// `writer-document` draws it with its number ("Note 1: Title"). `ref-kind`
// is its label prefix (nte, tip, wrn, imp, cau), or none when unlabelled.
#let writer-callout-figure(kind, ref-kind, type: "note", title: none, appearance: "default", body) = figure(
  kind: kind,
  numbering: if ref-kind == none { none } else { writer-number(ref-kind) },
  outlined: false,
  caption: title,
  metadata((writer-callout: type, appearance: appearance, body: body)),
)

#let writer-render-callout(it) = {
  let data = it.body.value
  // Unlabelled: the title, or the callout's name ("Note") when it has none.
  let name = if it.numbering == none {
    if it.caption != none { it.caption.body } else { it.supplement }
  } else [#it.supplement #it.counter.display(it.numbering)#if it.caption != none [: #it.caption.body]]
  writer-callout(type: data.writer-callout, title: name, appearance: data.appearance, data.body)
}

#let writer-subfloats(columns: 1, gutter: 1em, ..items) = {
  counter(figure.where(kind: "quarto-subfloat-fig")).update(0)
  counter(figure.where(kind: "quarto-subfloat-tbl")).update(0)
  grid(columns: columns, gutter: gutter, align: center + bottom, ..items)
}

// Where a Quarto code cell's output would be: Writer does not run code.
#let writer-cell-output(language) = block(
  width: 100%,
  inset: 0.8em,
  stroke: (paint: luma(60%), dash: "dashed"),
  radius: 2pt,
  align(center, text(size: 0.85em, fill: luma(35%))[Output of this #raw(language) cell appears when the manuscript is rendered with Quarto.]),
)

// A reference to a section: "Section 1.2", or for a chapter (a level-1
// heading, when `chapter` is given) "Chapter 3" or "Appendix A". A heading
// that is not numbered is referred to by its text.
#let writer-sec-ref(target, supplement: [Section], chapter: none, appendix: none) = context {
  let found = query(target)
  if found.len() == 0 { return text(fill: rgb("#b42318"))[?] }
  let h = found.first()
  if h.numbering == none { return link(target, h.body) }
  let name = if h.level == 1 and chapter != none {
    if writer-in-appendix(loc: h.location()) { appendix } else { chapter }
  } else { supplement }
  ref(target, supplement: name)
}

#let writer-no-supplement(s) = s == none or s == [] or s == [ ]

// ---------------------------------------------------------------------------
// Document-wide rules, applied by the main file.

#let writer-document(
  // Typst figure kind → caption name.
  supplements: (:),
  // Kind (fig, tbl, eq, thm, …) → Typst numbering pattern.
  patterns: (:),
  chapters: false,
  subref: "a",
  title-delim: [: ],
  // Headings deeper than this are not numbered.
  number-depth: none,
  // Names of proofs, remarks and solutions.
  terms: (:),
  // none turns heading numbering off (for a .typ layout, which numbers
  // headings itself); auto leaves it to the layout.
  section-numbering: auto,
  doc,
) = {
  let doc = doc
  writer-terms.update(t => t + terms)
  set heading(numbering: none) if section-numbering == none
  for (kind, name) in supplements.pairs() {
    doc = {
      show figure.where(kind: kind): set figure(supplement: name)
      doc
    }
  }
  writer-numbering.update((chapters: chapters, patterns: patterns, subref: subref))
  show figure.caption: set figure.caption(separator: title-delim)
  // Subfigures are captioned "(a) Left" under their parent's caption.
  show figure.where(kind: "quarto-subfloat-fig"): set figure(supplement: [], numbering: writer-subfloat-number)
  show figure.where(kind: "quarto-subfloat-tbl"): set figure(supplement: [], numbering: writer-subfloat-number)
  show figure: it => {
    if type(it.kind) != str or not it.kind.starts-with("quarto-subfloat-") { return it }
    let caption = if it.caption != none [#it.counter.display(it.numbering) #it.caption.body] else [#it.counter.display(it.numbering)]
    block(breakable: false, width: 100%, align(center, stack(dir: ttb, spacing: 0.5em, it.body, text(size: 0.9em, caption))))
  }
  show figure.where(kind: "quarto-float-lst"): set align(start)
  show figure: it => {
    if type(it.kind) != str { return it }
    if it.kind in writer-theorem-kinds { return writer-render-theorem(it) }
    if it.kind.starts-with("quarto-callout-") and it.body.func() == metadata { return writer-render-callout(it) }
    it
  }
  // Equations are numbered "(1)" but referred to as "Equation 1"; a
  // subfigure as "Figure 2a".
  show ref: it => {
    let el = it.element
    if el == none { return it }
    if el.func() == math.equation and el.numbering != none {
      let loc = el.location()
      let number = writer-format("eq", loc: loc, ..counter(math.equation).at(loc))
      return link(loc, if writer-no-supplement(it.supplement) [#number] else [#it.supplement~#number])
    }
    if el.func() == figure and type(el.kind) == str and el.kind.starts-with("quarto-subfloat-") {
      let loc = el.location()
      let parent-kind = "quarto-float-" + el.kind.slice(16)
      let parent = writer-format(el.kind.slice(16), loc: loc, ..counter(figure.where(kind: parent-kind)).at(loc))
      let sub = numbering(writer-numbering.at(loc).subref, counter(figure.where(kind: el.kind)).at(loc).last())
      return link(loc, if writer-no-supplement(it.supplement) [#parent#sub] else [#it.supplement~#parent#sub])
    }
    it
  }
  show heading.where(level: 1): it => {
    if chapters {
      for kind in supplements.keys() { counter(figure.where(kind: kind)).update(0) }
      counter(math.equation).update(0)
    }
    it
  }
  if number-depth != none {
    for level in range(number-depth + 1, 7) {
      doc = {
        show heading.where(level: level): set heading(numbering: none)
        doc
      }
    }
  }
  doc
}

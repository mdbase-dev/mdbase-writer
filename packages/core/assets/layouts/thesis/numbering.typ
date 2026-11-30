// Numbering for Quarto's own output of a thesis. With `crossref: chapters`
// (the layout's default), figures, tables, equations, callouts and theorems
// are numbered within chapters ("1.2"), and lettered after a book's
// `<appendices>` marker ("A.2"), the way Writer numbers them; without it,
// Quarto's own numbering. Writer numbers through its own library and does not
// read this partial.
$if(crossref.chapters)$
#let writer-thesis-appendix(loc) = query(selector(<appendices>).before(loc)).len() > 0 or state("appendix-state", none).at(loc) != none
#let writer-thesis-number(n) = {
  let pattern = if writer-thesis-appendix(here()) { "A.1" } else { "1.1" }
  numbering(pattern, counter(heading).get().first(), n)
}
#let equation-numbering = n => [(#writer-thesis-number(n))]
// Typst drops a numbering pattern's parentheses in references, but not a
// function's: "Equation 2.1", not "Equation (2.1)".
#show ref: it => {
  let el = it.element
  if el == none or el.func() != math.equation or type(el.numbering) != function { return it }
  let loc = el.location()
  let pattern = if writer-thesis-appendix(loc) { "A.1" } else { "1.1" }
  let number = numbering(pattern, counter(heading).at(loc).first(), counter(math.equation).at(loc).first())
  let supplement = if it.supplement == auto { el.supplement } else { it.supplement }
  link(loc, if supplement in (none, []) { number } else [#supplement~#number])
}
#let callout-numbering = writer-thesis-number
#let subfloat-numbering(n-super, subfloat-idx) = [#writer-thesis-number(n-super)#numbering("a", subfloat-idx)]

// Theorem configuration for theorion: numbered within chapters.
#let theorem-inherited-levels = 1
#let theorem-numbering(loc) = if writer-thesis-appendix(loc) { "A.1" } else { "1.1" }
$else$
#let equation-numbering = "(1)"
#let callout-numbering = "1"
#let subfloat-numbering(n-super, subfloat-idx) = {
  numbering("1a", n-super, subfloat-idx)
}
#let theorem-inherited-levels = 0
#let theorem-numbering(loc) = "1.1"
$endif$

#let theorem-render(prefix: none, title: "", full-title: auto, body) = {
  if full-title != "" and full-title != auto and full-title != none {
    strong[#full-title.]
    h(0.5em)
  }
  body
}

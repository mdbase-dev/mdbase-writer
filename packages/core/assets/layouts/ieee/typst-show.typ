#show: doc => ieee(
$if(title)$
  title: [$title$],
$endif$
  authors: (
$for(by-author)$
    (
      name: content-to-string([$it.name.literal$]),
$for(it.affiliations/first)$
$if(it.department)$
      department: [$it.department$],
$endif$
      organization: [$it.name$],
$if(it.city)$
      location: [$it.city$$if(it.country)$, $it.country$$endif$],
$elseif(it.country)$
      location: [$it.country$],
$endif$
$endfor$
$if(it.email)$
      email: [$it.email$],
$endif$
    ),
$endfor$
  ),
$if(abstract)$
  abstract: [$abstract$],
$endif$
  index-terms: ($for(keywords)$"$keywords$",$endfor$),
  paper-size: "$if(papersize)$$papersize$$else$us-letter$endif$",
  doc,
)
$if(toc)$
#outline(title: [$toc-title$], depth: $toc-depth$)
$endif$
$if(section-numbering)$
$else$
#set heading(numbering: none)
$endif$
// Tables are numbered "TABLE I" (Quarto applies no `tbl-labels` to Typst;
// Writer does, with the same result).
#show figure.where(kind: "quarto-float-tbl"): set figure(numbering: "I")
// An equation is referred to as "Equation 1", as elsewhere in Writer and
// Quarto, rather than charged-ieee's bare "(1)".
#show ref: it => {
  let el = it.element
  if el == none or el.func() != math.equation or el.numbering == none { return it }
  let number = numbering("1", ..counter(math.equation).at(el.location()))
  link(el.location(), if it.supplement in (none, auto, []) [#number] else [#it.supplement~#number])
}

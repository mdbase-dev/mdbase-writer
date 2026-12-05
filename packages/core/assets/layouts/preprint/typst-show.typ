#show: doc => arkheion(
$if(title)$
  title: [$title$],
$endif$
  authors: (
$for(by-author)$
    (
      name: content-to-string([$it.name.literal$]),
      email: [$it.email$],
      affiliation: [$for(it.affiliations)$$it.name$$sep$, $endfor$],
$if(it.orcid)$
      orcid: "$it.orcid$",
$endif$
    ),
$endfor$
  ),
$if(abstract)$
  abstract: [$abstract$],
$endif$
  keywords: ($for(keywords)$"$keywords$",$endfor$),
$if(date)$
  date: [$date$],
$endif$
  doc,
)
$if(lang)$
#set text(lang: "$lang$"$if(region)$, region: "$region$"$endif$)
$endif$
$if(section-numbering)$
#set heading(numbering: "$section-numbering$")
$else$
#set heading(numbering: none)
$endif$
$if(toc)$
#outline(title: [$toc-title$], depth: $toc-depth$)
$endif$

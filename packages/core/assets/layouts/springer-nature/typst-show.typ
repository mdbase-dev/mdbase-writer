#show: doc => springer-nature(
$if(title)$
  title: [$title$],
$endif$
  authors: (
$for(by-author)$
    (
      name: content-to-string([$it.name.literal$]),
      affiliations: ($for(it.affiliations)$$it.number$,$endfor$),
$if(it.email)$
      email: content-to-string([$it.email$]),
$endif$
$if(it.attributes.corresponding)$
      corresponding: true,
$endif$
$if(it.orcid)$
      orcid: "$it.orcid$",
$endif$
    ),
$endfor$
  ),
  affiliations: (
$for(by-affiliation)$
    (
      id: $it.number$,
$if(it.department)$
      department: [$it.department$],
$endif$
      institution: [$it.name$],
$if(it.city)$
      address: [$it.city$$if(it.country)$, $it.country$$endif$],
$elseif(it.country)$
      address: [$it.country$],
$endif$
    ),
$endfor$
  ),
$if(abstract)$
  abstract: [$abstract$],
$endif$
  keywords: ($for(keywords)$"$keywords$",$endfor$),
  doc,
)
$if(section-numbering)$
$else$
#set heading(numbering: none)
$endif$
$if(toc)$
#outline(title: [$toc-title$], depth: $toc-depth$)
$endif$

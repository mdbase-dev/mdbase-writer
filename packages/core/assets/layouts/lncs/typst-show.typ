#show: doc => lncs(
$if(title)$
  title: [$title$],
$endif$
$if(subtitle)$
  subtitle: [$subtitle$],
$endif$
$if(thanks)$
  thanks: [$thanks$],
$endif$
  authors: (
$for(by-author)$
    (
      name: content-to-string([$it.name.literal$]),
      affiliations: ($for(it.affiliations)$$it.number$,$endfor$),
$if(it.orcid)$
      orcid: "$it.orcid$",
$endif$
    ),
$endfor$
  ),
  affiliations: (
$for(by-affiliation)$
    (
      name: [$it.name$],
      address: ($if(it.department)$[$it.department$],$endif$$if(it.city)$[$it.city$],$endif$$if(it.country)$[$it.country$],$endif$),
    ),
$endfor$
  ),
  emails: ($for(by-author)$$if(it.email)$[$it.email$],$endif$$endfor$),
$if(abstract)$
  abstract: [$abstract$],
$endif$
  keywords: ($for(keywords)$"$keywords$",$endfor$),
$if(lang)$
  lang: "$lang$",
$endif$
$if(papersize)$
  paper: "$papersize$",
$endif$
$if(section-numbering)$
  sectionnumbering: "$section-numbering$",
$endif$
  doc,
)
$if(toc)$
#outline(title: [$toc-title$], depth: $toc-depth$)
$endif$

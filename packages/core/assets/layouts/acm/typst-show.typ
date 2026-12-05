#show: doc => acmart(
  format: "sigconf",
  // A submission: no ACM rights block, reference format or placeholder DOI.
  nonacm: true,
  bib-backend: "typst",
$if(title)$
  title: [$title$],
$endif$
$if(subtitle)$
  subtitle: [$subtitle$],
$endif$
  authors: (
$for(by-author)$
    (
      name: content-to-string([$it.name.literal$]),
$if(it.email)$
      email: content-to-string([$it.email$]),
$endif$
$if(it.orcid)$
      orcid: "$it.orcid$",
$endif$
$if(it.attributes.corresponding)$
      corresponding: true,
$endif$
      affiliation: (
$for(it.affiliations)$
        (
          institution: [$it.name$],
$if(it.department)$
          department: [$it.department$],
$endif$
$if(it.city)$
          city: [$it.city$],
$endif$
          // acmart requires a country.
          country: [$it.country$],
        ),
$endfor$
      ),
    ),
$endfor$
  ),
$if(abstract)$
  abstract: [$abstract$],
$endif$
$if(keywords)$
  keywords: ($for(keywords)$"$keywords$",$endfor$),
$endif$
  doc,
)
$if(section-numbering)$
$else$
#set heading(numbering: none)
$endif$
$if(toc)$
#outline(title: [$toc-title$], depth: $toc-depth$)
$endif$

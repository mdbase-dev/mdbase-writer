#show: doc => apa(
$if(title)$
  title: [$title$],
$endif$
$if(subtitle)$
  subtitle: [$subtitle$],
$endif$
$if(shorttitle)$
  short-title: [$shorttitle$],
$endif$
  authors: (
$for(by-author)$
    (
      name: [$it.name.literal$],
      affiliations: ($for(it.affiliations)$$it.number$,$endfor$),
    ),
$endfor$
  ),
  affiliations: (
$for(by-affiliation)$
    [$if(it.department)$$it.department$, $endif$$it.name$],
$endfor$
  ),
$if(author-note)$
  author-note: [$author-note$],
$endif$
$if(abstract)$
  abstract: [$abstract$],
  abstract-title: [$labels.abstract$],
$endif$
  keywords: ($for(keywords)$"$keywords$",$endfor$),
$if(documentmode)$
  mode: "$documentmode$",
$endif$
$if(course)$
  course: [$course$],
$endif$
$if(professor)$
  professor: [$professor$],
$endif$
$if(duedate)$
  due-date: [$duedate$],
$elseif(date)$
  due-date: [$date$],
$endif$
$if(papersize)$
  paper: "$papersize$",
$endif$
$if(lang)$
  lang: "$lang$",
$endif$
$if(region)$
  region: "$region$",
$endif$
  doc,
)
$if(section-numbering)$
// APA headings show no numbers, but numbered sections can still be referred to.
#set heading(numbering: "$section-numbering$")
$endif$
$if(toc)$
#outline(title: [$toc-title$], depth: $toc-depth$)
#pagebreak(weak: true)
$endif$

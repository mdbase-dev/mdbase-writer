#set page(
  paper: $if(papersize)$"$papersize$"$else$"a4"$endif$,
$if(margin)$
  margin: ($for(margin/pairs)$$margin.key$: $margin.value$,$endfor$),
$endif$
  numbering: $if(page-numbering)$"$page-numbering$"$else$"1"$endif$,
  columns: $if(columns)$$columns$$else$1$endif$,
  fill: white,
)

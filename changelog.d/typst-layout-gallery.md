## Added

- Seven new layouts: report, preprint (in the style of an arXiv LaTeX preprint), APA 7th edition paper, IEEE conference paper, ACM conference paper, Springer LNCS paper and Springer Nature article, alongside the article and thesis. New manuscript and Settings show every layout as a picture of its first page. Choosing a layout in New manuscript also chooses its citation style, and Settings offers to switch to it. Three citation styles come with them: ACM, Springer LNCS and Springer (numeric).
- Typst packages: a manuscript or a collection layout can import packages from Typst Universe (`#import "@preview/…"`). Writer uses the copy a Quarto extension in the collection carries, then its own bundled copies, then downloads the package from packages.typst.org, sending only its name and version.
- The fonts the new layouts use (TeX Gyre Termes and Cursor, Libertinus Sans and Math, New Computer Modern, Inconsolata) load only when a document uses them.
- The Quarto project export includes the Typst packages and fonts a layout needs, so `quarto render` typesets it the same way offline.

## Changed

- Word export uses the article's Word styles for every layout except the article and thesis, and says so.

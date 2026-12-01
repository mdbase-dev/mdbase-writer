## Fixed

- Citations from a manuscript's bibliography files (`.bib`, CSL-JSON, CSL-YAML) resolve in the preview and the PDF. Writer read the file, but the typesetter did not receive its text, so its entries were unresolved and `nocite` left them out.

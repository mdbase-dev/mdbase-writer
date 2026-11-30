## Changed

- A source's highlights open at once. Writer reads a library's highlights together when the Sources panel first shows, in a handful of requests. Before, opening a source made three requests for each of its highlights, one after another, and made them again each time the source was opened. Searching highlights uses the same read, where it read every source in turn. In a library with more than 5,000 highlights only the open manuscript's sources are read ahead; any other source reads its highlights several at a time when opened.
- Highlights are read again only when they change. A comment, an edited source or a new highlight elsewhere no longer makes Writer re-read the highlights it already has.

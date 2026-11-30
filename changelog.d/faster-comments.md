## Changed

- Comments load faster. Writer reads each comment once, several at a time, and reads it again only when it changes. Before, every change to the collection made three requests for each comment in the manuscript, one after another.

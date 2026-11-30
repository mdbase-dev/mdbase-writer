## Fixed

- In large collections, writing no longer brings up "Some collection data could not be loaded. The library changed while loading." (`invalid_request: cursor_stale`). Saving a manuscript used to make Writer reload the whole collection, and the next save broke that reload; after a few broken reloads Writer showed the error. A manuscript save now keeps the loaded library and reloads only the manuscript list. While saves keep arriving during a load, Writer waits for a pause and tries again instead of giving up.

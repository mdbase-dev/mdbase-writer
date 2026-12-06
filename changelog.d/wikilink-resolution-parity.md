## Changed

- Writer now asks the collection where links lead, so wikilinks, embeds, images, highlight sources and comment targets resolve exactly as in mdbase Editor and every other mdbase app (spec 08). A wikilink with a `/` is read from the collection root unless it starts with `./` or `../`; a bare name prefers the record in its own folder; a link that leaves the collection no longer resolves.
- New figures are stored in a `figures` folder beside the chapter they go into, and linked from that chapter's folder, so other apps find them.
- Quarto imports link records in other folders by their collection path.
- Embedded chapters open as soon as the collection answers, without waiting for the full collection index.

## Fixed

- An image path that earlier Writer versions wrote from the collection root still shows, with a warning and a quick fix that adds the leading `/` other apps need.
- The worked example's figure path starts with `/`, so it names the collection's `figures` folder from any manuscript folder.

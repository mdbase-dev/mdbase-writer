## Changed

- Writer's SDK intake accepts the unified Connect npm publisher (`publish-npm.yml`) as well as the legacy signer, chosen by the committed receipt. A unified SDK must be signed at exactly `refs/tags/v<version>`, with the provenance commit equal to its `mdbaseRelease.commit`; its protocol, UI and i18n must be pinned at the same version and signed by the same tag run and commit. `pnpm test` now also checks the installed SDK's name, environment, trust and locked integrity. The superseded beta.212 production original is removed.

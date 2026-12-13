# Developing OpenRouter AI Services

## Code and checks

- BB loads the settings UI from `app.tsx` and registers the three AI services in `server.ts`. Keep shared service IDs and request/response schemas in `contract.ts`. Existing BB installations use the service IDs to remember their assignments.
- Keep OpenRouter requests and API credentials on the server. Cover provider behavior in `openrouter.test.ts` and BB service integration in `server.test.ts`.
- From the repository root, install the locked dependencies with `npm ci`. Run `npm run typecheck`, `npm test`, and `npm run build` to validate a change. The build uses the BB CLI on PATH.

## Commits and versions

Use [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/) with an imperative subject. For example, `fix(voice): preserve the draft transcription hint`. Use `feat` for features, `fix` for bug fixes, and a type such as `docs`, `test`, or `chore` for supporting changes. Mark breaking changes with `!` or a `BREAKING CHANGE:` footer and describe how users can migrate.

Use [Semantic Versioning](https://semver.org/). Choose the release version from the changes since the previous release. Use PATCH for compatible fixes and MINOR for compatible features. From 1.0.0 onward, incompatible changes require MAJOR. While the plugin is at 0.x, call out any compatibility break in the release notes. Keep the root package version in `package.json` and `package-lock.json` in sync.

## Community Marketplace release

1. Check the listing in `package.json`, the full description in `PLUGIN_OVERVIEW.md`, and the images referenced by `bbMarketplace.screenshots`. Run `bb plugin publish --check` from the plugin root.
2. Commit the release files, tag that commit with the package version prefixed by `v`, and push the release commit and tag when publication is approved.
3. For the first listing, verify the remote tag points to the intended commit. Then add the GitHub repository topic `bb-plugin` as the **last publishing action**. The crawler uses this topic to discover the repository. Keep the topic in place for subsequent releases.
4. Verify that the Marketplace [crawler report](https://getbb.app/marketplace/index/v1/report.json) lists the expected version.

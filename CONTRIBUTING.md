# Contributing

Read [README.md](README.md) first for the current architecture, package layout, and release workflow.
Use [docs/release-checklist.md](docs/release-checklist.md) before merging a release PR.
Use the `Event Wiring` section in [docs/guide/architecture.md](docs/guide/architecture.md) when working on manager event contracts.

## Prerequisites

- Node `>=22.13.0`
- pnpm `>=11.0.0` (the exact version is pinned by `packageManager` in the root
  `package.json`, so Corepack installs the same one CI uses)

## Setup

```bash
pnpm install
pnpm setup:hooks
```

## Daily Commands

```bash
pnpm test
pnpm test:watch
pnpm lint:fix
pnpm format
```

## Validation And Packaging

Run these before opening a release PR or shipping package changes:

```bash
pnpm verify
pnpm pack:check
```

If you changed the web demo or bundling behavior, also run:

```bash
pnpm build:web
```

## Changesets

Publishable package changes require a changeset:

```bash
pnpm changeset
```

Use a changeset when you change public package code, package metadata, exports, or runtime behavior.

Do not add a changeset for docs-only or demo-only changes.

## Release Flow

1. Land package changes with a changeset.
2. Push to `main`.
3. GitHub Actions opens the release PR.
4. Merge the release PR to publish bumped packages to npm.

## Updating The Iki Engine

For `@charivo/render-iki` moving to a new `@ikijs/*` release:

1. Read `packages/engine/CHANGELOG.md` in the [Iki repo](https://github.com/zeikar/iki).
2. Bump both `@ikijs/engine` and `@ikijs/format` in `packages/render-iki/package.json`,
   then run `pnpm install` and commit the lockfile with it.
3. Copy `hero.iki` and `mint.iki` from `examples/playground/public/` in the Iki
   repo, at the `@ikijs/engine@<version>` tag being adopted (not `main`), to
   `examples/web/public/iki/`. That is the one copy of each; `examples/iki-test`
   imports them. `hero.iki` is whatever the Iki site hero was at that commit.
4. Update `examples/web/src/app/config/characters/Twin.ts` and `Mint.ts`
   (`gazeOrigin`, `canvasAspect`, `view`) until `characters/index.test.ts`
   passes. If `hero.iki` is now a different character, also edit Twin's
   `name`, `description` and `personality` by hand; no test catches those.
5. Update the engine version strings in `packages/render-iki/README.md` (the
   pinned minor under Install, and the Gaze section).
6. Add a `@charivo/render-iki` changeset: `patch` for an engine bump with no
   change to the adapter's public surface, `minor` if the surface or contract changes.
7. The web demo uses this package's built `dist`: run
   `pnpm --filter @charivo/render-iki build` before judging an adapter change in
   the browser (`pnpm dev:web` builds first).

## PR And Commit Notes

- Keep commit messages short and imperative.
- Use conventional prefixes when possible: `feat`, `fix`, `refactor`, `docs`, `test`, `chore`.
- Mention the affected package or area when the change is scoped.

Do not edit published package versions by hand.

# ZenKit releases

Publishing pipeline for the npm package [`@zenrick/zenkit`](https://www.npmjs.com/package/@zenrick/zenkit).

This repository holds only the release routine and the contents of the published package.

## How a release happens

1. In the private ZenKit repository, run `npm pack --ignore-scripts`, then here run `node scripts/import-package.mjs <tarball.tgz>`. It replaces `package/` only if the manifest passes `scripts/check-package.mjs`.
2. Commit the new `package/` on `main` and push. The push triggers `.github/workflows/publish.yml`.
3. The workflow publishes the version with npm Trusted Publishing (OIDC, no token), unless that exact version is already on npm.

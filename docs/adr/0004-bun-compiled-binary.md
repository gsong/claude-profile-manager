# Ship ccp as a Bun-compiled binary, not a Node package on npm

ccp is TypeScript that `bun build --compile` turns into a standalone binary. CI attaches the binary to a GitHub release, and mise installs it as `github:gsong/claude-profile-manager`. The binary carries its own runtime, so users need neither Node nor Bun. The code may call Bun-only APIs (`Bun.spawn`, `Bun.file`, `bun test`). This follows sprout, which ships the same way.

## Considered Options

- **Node on npm.** Rejected because every user would need Node. The `claude` shim also runs on every Claude start, so a standalone binary that starts fast matters more here than in most tools.
- **Bun script on npm.** Rejected because every user would need Bun installed.

## Consequences

- Moving to Node means replacing every Bun-only API call and the `bun test` suite.
- v1 builds only macOS arm64, which matches the macOS-only Keychain design. Each new platform needs one more `--target` in the release workflow.
- Nothing is published to npm.

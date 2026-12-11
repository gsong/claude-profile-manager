# Public tool, private profile config

The tool (`ccp` and its `claude` shim) is public, in `gsong/claude-profile-manager`. It ships like sprout: a Bun-compiled binary on GitHub releases, installed with `mise use -g github:gsong/claude-profile-manager`. The profile config is the default profile, the bindings, each profile's account (org, label and color) and the overlays. It lives in the private repo `gsong/claude-profiles-private`, cloned to `~/.config/claude-profiles` on each Mac.

The profile config names clients and their marketplaces, so it can't be public. It must also sync between Macs, so it can't live in untracked local files. A private tool repo would need a GitHub token for every mise install, and other people couldn't use the tool.

The status line scripts (`cc-auth-status.mjs` and `cc-time-left.mjs`) stay in the dotfiles. Each one is correct using only `CLAUDE_CONFIG_DIR`. The shim adds profile details to them through env vars. They keep working in Claude sessions that ccp didn't start.

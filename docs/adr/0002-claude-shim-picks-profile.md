# A `claude` shim picks the profile and applies its overlay

A symlink named `claude` points at the `ccp` binary and sits ahead of the real `claude` on PATH. Each time it runs, it does four things:

1. It picks the profile. An already-set `CLAUDE_CONFIG_DIR` wins first, then the longest matching binding, then the default.
2. It sets `CLAUDE_CONFIG_DIR`.
3. It adds `--settings` with that profile's overlay.
4. It execs the real `claude`.

We chose this over a launcher-only design. Tools such as ccmcp find Claude with `which claude` and start it themselves. Without the shim, those starts would get the wrong account or skip the overlay. We also chose it over mise `[env]` bindings and a shell-rc default. Those live in local files that don't sync between Macs. The shell-rc export would also put a client name in the public dotfiles.

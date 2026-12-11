# claude-profile-manager

Run Claude Code under several claude.ai accounts at once: one account per terminal pane, one shared config.

## Status

The design is done and nothing is built yet. The terms are in [GLOSSARY.md](GLOSSARY.md), and the decisions are in [docs/adr/](docs/adr/). The commands below describe the plan, not a release.

## The problem

Claude Code keeps its login, history and plugins in one config directory, `~/.claude` by default. Setting `CLAUDE_CONFIG_DIR` points a session at another directory, and that directory gets its own login. That much works today. What it leaves to you:

- Every new directory starts empty, so your settings, hooks, skills and instructions have to reach it somehow.
- Each pane has to start with the right account, including panes started by other tools such as [ccmcp](https://github.com/gsong/ccmcp).
- Some plugins belong to one account only, such as an employer's or a client's marketplace.

## How it will work

Each account gets a **profile**: a directory under `~/.claude-profiles/<name>`. It holds that account's login, history and plugins. No account owns `~/.claude`. It keeps only the **shared config**, and each profile symlinks it in: `CLAUDE.md`, `settings.json`, `rules/`, `skills/`, `hooks/` and the rest.

What differs per account goes in the profile's **overlay**, a Claude settings file passed with `--settings`. Claude Code merges `enabledPlugins` and `extraKnownMarketplaces` key by key on top of the shared `settings.json`, so the overlay only lists what it adds or turns off. We checked that merge with a prototype.

A `claude` shim sits ahead of the real binary on your PATH ([ADR 0002](docs/adr/0002-claude-shim-picks-profile.md)). Every start goes through it, including starts from other tools. It picks the profile in this order:

1. A `CLAUDE_CONFIG_DIR` that is already set.
2. The longest **binding** that matches the current directory.
3. The **default profile**.

It then sets `CLAUDE_CONFIG_DIR`, adds the overlay and runs the real `claude`.

The default, the bindings and each profile's account live in the **profile config**. It is a git repo you keep private and clone on each Mac ([ADR 0003](docs/adr/0003-public-tool-private-profile-config.md)). Profile names and marketplace names often name your clients, so they stay out of public dotfiles. A sketch:

```toml
default = "work"

[profiles.work]
org = "<claude.ai org id>"
label = "Work"

[profiles.client-a]
org = "<claude.ai org id>"
label = "Client A"

[bindings]   # paths relative to ~
"src/client-a" = "client-a"
```

## Planned commands

The tool will be one binary, `ccp`, installed with mise:

```sh
mise use -g github:gsong/claude-profile-manager   # planned, no release yet
```

- `ccp <profile> [command...]` runs a command under that profile. The command defaults to `claude`, and `ccp client-a ccmcp` works too.
- `ccp new <profile>` creates the profile directory and its symlinks.
- `ccp bind <profile> [dir]` binds a directory to a profile.
- `ccp migrate [--from <dir>] [--apply]` copies history out of an existing `~/.claude`, or another config dir, into the profiles. It splits transcripts, `file-history`, `history.jsonl` and the per-project entries in `.claude.json` by binding. Anything unbound goes to the default profile. Without `--apply` it prints the plan and copies nothing. It never changes the source, and when a file exists on both sides the newer copy wins.
- `ccp install-shim` puts the `claude` shim on your PATH.

## Status line

The shim exports the profile to everything Claude Code starts, status line commands included:

- `CCP_PROFILE`: the profile name.
- `CCP_EXPECTED_ORG`: the org the profile should be logged into.
- `CCP_LABEL` and `CCP_COLOR`: how to show it.

A status line script can show the label and warn when the logged-in org doesn't match. Scripts that only read `CLAUDE_CONFIG_DIR` keep working without the shim.

## Known limits

- macOS only for now. The design targets logins stored in the macOS Keychain.
- Claude Code's docs say each config directory gets its own Keychain entry, but we have not tested two profiles logged in side by side yet.
- A `claude` started without the shim on PATH, such as from cron, falls back to `~/.claude` and finds no login.
- When `--settings` is passed twice, Claude Code keeps only the last one. The shim merges your `--settings` over the overlay, so both apply.

## Docs

- [GLOSSARY.md](GLOSSARY.md): the terms this README uses in bold.
- [docs/adr/](docs/adr/): why the design looks like this.

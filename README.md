# claude-profile-manager

Run Claude Code under several claude.ai accounts at once: one account per terminal pane, one shared config.

## Status

Version 0.4.1 makes `ccp new` link a shared file that is itself a link, such as a stowed `settings.json`, straight to the real file, so Claude Code's settings saves reach it. ccp runs on macOS on Apple silicon only. The terms are in [GLOSSARY.md](GLOSSARY.md), and the decisions are in [docs/adr/](docs/adr/).

## The problem

Claude Code keeps its login, history and plugins in one config directory, `~/.claude` by default. Setting `CLAUDE_CONFIG_DIR` points a session at another directory, and that directory gets its own login. That much works today. What it leaves to you:

- Every new directory starts empty, so your settings, hooks, skills and instructions have to reach it somehow.
- Each pane has to start with the right account, including panes started by other tools such as [ccmcp](https://github.com/gsong/ccmcp).
- Some plugins belong to one account only, such as an employer's or a client's marketplace.

## How it works

Each account gets a **profile**: a directory under `~/.claude-profiles/<name>`. It holds that account's login, history and plugins. No account owns `~/.claude`. It keeps only the **shared config**, and each profile symlinks it in: `CLAUDE.md`, `settings.json`, `rules/`, `skills/`, `hooks/` and the rest.

What differs per account goes in the profile's **overlay**, a Claude settings file passed with `--settings`. Claude Code merges `enabledPlugins` and `extraKnownMarketplaces` key by key on top of the shared `settings.json`, so the overlay only lists what it adds or turns off. We checked that merge with a prototype.

Two profiles can also share one account. Give both the same `org` in the profile config, and run `/login` once in each. This splits one account's work into separate contexts:

- **Separate:** history, project memory, plugins, label and overlay.
- **Still common to both:** the account's usage limits and the shared config.

We haven't run two profiles on one account side by side yet.

A `claude` shim sits ahead of the real binary on your PATH ([ADR 0002](docs/adr/0002-claude-shim-picks-profile.md)). Every start goes through it, including starts from other tools. It picks the profile in this order:

1. A `CLAUDE_CONFIG_DIR` that is already set.
2. The longest **binding** that matches the current directory.
3. This Mac's **default profile**, when the profile config sets one for it under `[machines.<name>]`.
4. The top-level **default profile**.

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

[machines.mac-b]   # this Mac's name, from `scutil --get LocalHostName`
default = "client-a"

[bindings]   # paths relative to ~
"src/client-a" = "client-a"
```

A `[machines.<name>]` table gives one Mac its own default. ccp matches `<name>` against `scutil --get LocalHostName`, or `hostname -s` when that gives nothing. A Mac used for one client can then start in that client's profile outside any bound dir, without a login to the top-level default. Bindings still beat it, and a Mac with no table uses the top-level default.

## Install

Each release on GitHub carries one binary, `ccp`. Install it with [mise](https://mise.jdx.dev), then put the `claude` shim on your PATH:

```sh
mise use -g github:gsong/claude-profile-manager
ccp install-shim
```

When the shim isn't the first `claude` on your PATH, `ccp install-shim` prints an `export PATH=...` line. Add that line to your shell's startup file.

[docs/setup.md](docs/setup.md) walks through the whole setup: converting a Mac that already uses `~/.claude`, or setting up a new one.

## Commands

- `ccp <profile> [command...]` runs a command under that profile. The command defaults to `claude`, and `ccp client-a ccmcp` works too.
- `ccp new <profile>` creates the profile directory and its symlinks. The profile must already be in `config.toml`.
- `ccp bind <profile> [dir]` binds a directory to a profile.
- `ccp profile [dir]` prints the profile that `claude` starts under in a directory on this Mac: its longest binding, else this Mac's default profile. It ignores a set `CLAUDE_CONFIG_DIR`. A directory that doesn't exist is an error.
- `ccp migrate [--from <dir>] [--apply]` copies history out of an existing `~/.claude`, or another config dir, into the profiles. It splits transcripts, `file-history`, `history.jsonl` and the per-project entries in `.claude.json` by binding. Anything unbound goes to this Mac's default profile. A move that `ccp move-records` recorded wins over the bindings: records under its old path go to its profile, renamed to its new path. Without `--apply` it prints the plan and copies nothing. It never changes the source, and when a file exists on both sides the newer copy wins.
- `ccp move-records <dir> --to <profile> [--path <new dir>] [--apply [--include-name-matches]]` moves a directory's records out of the other profiles into one profile. Use it after `ccp bind` changes the binding of a directory that already has sessions, or after a repo moves to a path bound to another profile. It moves the directory's transcripts, their `file-history`, its `history.jsonl` lines and its `.claude.json` entries, along with those of every directory below it. With `--path`, every record is renamed to the new path, the `cwd` in each transcript line included. A project folder with no transcripts, such as one that holds only `memory/`, has no recorded path, so it matches by its folder name, which can't tell `/` from `-` or `.`. A path the profile records under that name, or a sibling such as `src/app-c` that exists on disk, settles whose folder it is. The plan marks a folder nothing settles `(matched by name)`, and `--apply` refuses to move it until you check it and add `--include-name-matches`. With `--apply` it also records the move under `[moves]` in `config.toml`, so a later `ccp migrate` sends the old path's records to the same profile and path instead of copying them back. Without `--apply` it prints the plan, moves nothing and records nothing. It refuses to move while a `claude` session runs in either path, and it refuses a move that would loop back through an earlier one, or one onto a path that an earlier move left, since migrate would send the records on through that move. Delete the earlier move's line first if it's over. A file that already exists in the target blocks the move, unless it matches the moved file, as a copy from an earlier migrate does; then the source copy is deleted.
- `ccp install-shim` puts the `claude` shim on your PATH.

## Status line

The shim exports the profile to everything Claude Code starts, status line commands included:

- `CCP_PROFILE`: the profile name.
- `CCP_EXPECTED_ORG`: the org the profile should be logged into.
- `CCP_LABEL` and `CCP_COLOR`: how to show it.

A status line script can show the label and warn when the logged-in org doesn't match. Scripts that only read `CLAUDE_CONFIG_DIR` keep working without the shim.

## Known limits

- macOS on Apple silicon only. ccp relies on Claude Code keeping each profile's login in its own macOS Keychain entry. We ran two profiles logged in side by side, and each kept its own account.
- A `claude` started without the shim on PATH, such as from cron, falls back to `~/.claude` and finds no login.
- When `--settings` is passed twice, Claude Code keeps only the last one. The shim merges your `--settings` over the overlay, so both apply.

## Docs

- [GLOSSARY.md](GLOSSARY.md): the terms this README uses in bold.
- [docs/setup.md](docs/setup.md): converting a Mac to profiles, or setting up a new one.
- [docs/adr/](docs/adr/): why the design looks like this.

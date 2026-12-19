# Setting up a Mac

There are two paths onto ccp. A Mac that already keeps its Claude Code history in `~/.claude` gets converted: ccp copies that history into the profiles. A Mac with no history gets set up from scratch. Both paths end with the same checks.

## Before you start

You need:

- macOS on Apple silicon.
- [mise](https://mise.jdx.dev), to install ccp.
- A private git repo for the profile config. It names your accounts, and often your clients, so it stays out of public dotfiles ([ADR 0003](adr/0003-public-tool-private-profile-config.md)).

The profile config lives at `~/.config/claude-profiles`. It holds `config.toml` and one optional overlay per profile:

```text
~/.config/claude-profiles/
  config.toml
  overlays/
    work.json
    client-a.json
```

A fuller `config.toml` than the README's:

```toml
default = "work"

# Items in ~/.claude, beyond the standard ones, that every profile links.
# Keep this key above the first [profiles.*] table.
shared = ["references"]

[profiles.work]
org = "<claude.ai org id>"
label = "Work"
color = "brightYellow"

[profiles.client-a]
org = "<claude.ai org id>"
label = "Client A"
color = "brightMagenta"

# A Mac's own default, used in place of the top-level one on that Mac.
# Match the name with `scutil --get LocalHostName`.
[machines.mac-b]
default = "client-a"

[bindings]   # paths relative to ~
"src/client-a" = "client-a"

[moves]      # written by ccp move-records --apply; paths relative to ~
"src/old/app" = { to = "src/client-a/app", profile = "client-a" }
```

The `org` of a logged-in config dir is the `orgId` in `claude auth status`. An overlay is a Claude settings file. It usually holds only `extraKnownMarketplaces` for that account's plugin marketplace:

```json
{
  "extraKnownMarketplaces": {
    "client-a-marketplace": {
      "source": { "source": "github", "repo": "client-a/plugins" }
    }
  }
}
```

## Convert an existing Mac

### 1. Install ccp

```sh
mise use -g github:gsong/claude-profile-manager
eval "$(mise env)"
```

mise refuses a release younger than its `minimum_release_age` setting. When it does, add `"github:gsong/claude-profile-manager"` to `minimum_release_age_excludes` in `~/.config/mise/config.toml` and run the install again.

### 2. Put the shim on PATH

```sh
ccp install-shim
```

It links `~/.local/share/ccp/bin/claude` to ccp. When that link isn't the first `claude` on your PATH, it prints an `export PATH=...` line. Add the line to your shell's startup file. It must come after anything that prepends `~/.local/bin`, where Claude Code's installer puts the real `claude`. Then open a new shell and check the order:

```sh
type -a claude
```

The shim must come first.

### 3. Clone the profile config

```sh
git clone <your private profile config repo> ~/.config/claude-profiles
```

### 4. Clear old profile dirs

Skip this step if `~/.claude-profiles` doesn't exist yet.

`ccp new` links shared items such as `settings.json` and `skills/` into the profile dir. It refuses to replace a real file or directory with a link, so earlier experiments with `CLAUDE_CONFIG_DIR` can block it. When a shared file in `~/.claude` is itself a link, as stow makes, the profile links straight to the real file. Claude Code saves settings by following one link and replacing the file it finds, so a second link would be overwritten with a plain copy. Running `ccp new` again moves older links that go through `~/.claude`. Move those items aside, outside the profile dir. Keep the login, `.claude.json` and history where they are.

### 5. Make the profiles and log in

Run `ccp new` once for each profile in `config.toml`:

```sh
ccp new work
ccp new client-a
```

Then log in to each one. `ccp <name>` starts Claude under that profile. Run `/login` there with the matching account, then exit.

```sh
ccp client-a
```

Each login goes to its own Keychain entry, so a new login never replaces another profile's.

### 6. Migrate the history

Close every other Claude session first. A running session keeps writing to `~/.claude`, and those later lines won't be in the copy.

Print the plan, read it, then apply it:

```sh
ccp migrate
ccp migrate --apply
```

The plan lists each project dir, `file-history` dir and `history.jsonl` against the profile it goes to. Check that no client path lands in the default profile, or in this Mac's default when `[machines.<name>]` sets one. Anything unbound goes there, so a missing binding shows up here. Fix it with `ccp bind`, then run the plan again.

Migrate copies and never moves, so `~/.claude` stays as it was. Running it again is safe: it copies only what is missing or newer. A second run after the current session ends picks up that session too.

If records land in the wrong profile, or a repo has moved, fix them with `ccp move-records`. It records each move under `[moves]` in `config.toml`, and migrate follows it: a rerun sends that path's records from `~/.claude` to the move's profile under the new path, rather than copying them back where they started. The moves sync with the profile config, so a second Mac's migrate follows them too. To drop a move, delete its line by hand. Each entry is an inline table such as `"src/old/app" = { to = "src/new/app", profile = "client-a" }`, naming a listed profile; migrate and move-records stop with an error on any other shape. Migrate routes each transcript by its own `cwd`, so a dir shared by sibling paths like `src/old/app` and `src/old-app`, which Claude names alike, splits between them.

History in another config dir migrates the same way with `--from <dir>`. A Docker volume, for example, needs copying out first:

```sh
mkdir claude-config
docker run --rm -v <volume>:/v:ro -v "$PWD/claude-config":/out alpine \
  cp -a /v/projects /v/history.jsonl /v/file-history /v/.claude.json /out/
ccp migrate --from "$PWD/claude-config"
```

### 7. Move client marketplaces into overlays

A marketplace in the shared `~/.claude/settings.json` reaches every profile. Move each client's marketplace into that client's overlay, then delete it from the shared file.

## Set up a new Mac

A new Mac follows the same steps with less to do:

1. Install ccp and the shim, as in steps 1 and 2 above.
2. Clone the profile config, or write `config.toml` by hand.
3. Run `ccp new` for each profile and log in to each one.

A Mac used for one client only needs a login to that client's profile alone. Give it its own default under `[machines.<name>]`, named by `scutil --get LocalHostName`, so starts outside a bound dir use that profile and don't ask for a login to the top-level default.

There's no history to migrate, and no old profile dirs to clear.

When you write `config.toml` by hand, a profile's org isn't known until you log in. Put a placeholder in `org`, log in, then copy the `orgId` from `claude auth status`, run under that profile:

```sh
ccp client-a claude auth status
```

Until the real org is in, a status line that checks `CCP_EXPECTED_ORG` warns about the wrong org.

## Check it works

In a bound dir and in an unbound dir, ask the shim which account it picks:

```sh
cd ~/src/client-a && claude auth status
cd ~ && claude auth status
```

Each should report its profile's org. Then start the Claude TUI in each dir and check:

- `/status` shows the right organization. Its setting sources include "Command line arguments" when the profile has an overlay.
- `/resume` lists that profile's old sessions.
- The status line shows the profile's label, if your status line reads `CCP_LABEL`.

## What you'll see the first time

Each profile is a fresh config dir to Claude Code, so the first start in each repeats some one-time steps:

- Claude's first-run setup, starting with the theme picker.
- A prompt to trust a folder that `~/.claude.json` has no record for. Migrate carries over the records it finds there.
- A plugin download, since each profile keeps its own plugins.

Resuming an old session can show a notice like this one:

```text
Copied to <email> (<org>). The original stays with the account that started it.
```

`~/.claude` held one login at a time. Some old sessions ran under a different account from their profile's. Resuming one copies it to the profile's account. The original stays as it was.

## Status line scripts

The shim exports `CCP_PROFILE`, `CCP_EXPECTED_ORG`, `CCP_LABEL` and `CCP_COLOR` to everything Claude Code starts. A script that keeps a cache needs one per config dir, or two profiles read each other's data.

A script that reads the OAuth token from the Keychain needs the profile's entry. Claude Code names it `Claude Code-credentials-<hash>`. The hash is the first 8 hex digits of the sha256 of the config dir's path, NFC-normalized. The plain `Claude Code-credentials` entry belongs to `~/.claude`. For example:

```sh
dir="$HOME/.claude-profiles/work"
hash=$(printf '%s' "$dir" | shasum -a 256 | cut -c1-8)
security find-generic-password -s "Claude Code-credentials-$hash" -w
```

## Afterwards

The runtime data in `~/.claude` stays behind after the migrate: projects, history, plugins and the rest. Delete it once the profiles have run for a while and you no longer need the original.

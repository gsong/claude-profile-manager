# Claude profile manager

Runs Claude Code on one Mac under several claude.ai accounts at once, one account per pane, with shared config.

## Language

**Account**:
One claude.ai organization login, such as an employer's, a client's or a personal one.
_Avoid_: Login, org, subscription

**Profile**:
A named Claude config directory that holds exactly one account's login, history and plugins. An account usually has one profile, but can have several.
_Avoid_: Config dir, environment, workspace

**Default profile**:
The profile a pane uses when nothing chose one. The profile config names it, and can name a different one for each Mac.

**Shared config**:
The settings, instructions, hooks, skills and MCP configs that every profile uses. It lives in `~/.claude`, which belongs to no account.
_Avoid_: Base profile, common config

**Overlay**:
A profile's own settings, layered on top of the shared config. They hold what differs per account, such as which plugins are enabled.
_Avoid_: Extra settings, per-profile config

**Binding**:
A rule that ties a directory, and everything below it, to one profile.
_Avoid_: Mapping, association

**Move**:
A record that a directory's records left one path for another and now belong to one profile. Migrate follows it.
_Avoid_: Rename, redirect, migration

**Profile config**:
The private, synced record of every profile's account, label and overlay, plus the bindings, the moves and the default profile.
_Avoid_: Data repo, private repo, accounts file

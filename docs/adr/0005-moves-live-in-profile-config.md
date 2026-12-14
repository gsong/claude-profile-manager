# Moves live in the profile config

`ccp move-records --apply` records each move in a `[moves]` table in `config.toml`, beside `[bindings]`. Each entry maps a home-relative old path to its new path and profile. `ccp migrate` follows these moves before it looks at bindings, so a rerun sends records from `~/.claude` to where `move-records` put them, instead of copying them back to the profile they left.

The moves live in the synced profile config, not in a per-machine file such as a ledger in the profile dir. A second Mac converted later has the same old paths in its own `~/.claude`, and its migrate has to follow the same moves.

A stateless fix, where migrate recognizes records that already sit in another profile, was rejected. Older `history.jsonl` lines carry no `sessionId`, and a renamed record no longer matches its source, so a moved line can't be recognized without knowing the rename.

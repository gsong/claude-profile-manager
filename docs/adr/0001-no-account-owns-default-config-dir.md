# No account owns ~/.claude

Every profile, the default one included, lives in its own directory under `~/.claude-profiles/<name>`. `~/.claude` holds only shared config and has no login. The `claude` shim applies the default profile when nothing else chose one (ADR 0002). The profile config names the default (ADR 0003).

We rejected letting the default account keep `~/.claude` with `CLAUDE_CONFIG_DIR` unset. The default account changes over time, for example when a personal subscription starts or lapses. With this layout, changing the default edits one line of profile config. It needs no re-login and no history move. The cost is a one-time move of the existing login and history out of `~/.claude`. Also, a `claude` started without the shim on PATH (a GUI launcher, cron) falls back to `~/.claude` and finds no login.

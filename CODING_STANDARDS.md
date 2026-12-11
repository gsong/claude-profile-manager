# Coding Standards

How to write ccp's code. The rules for how the CLI behaves live in the README and `docs/adr/`, not here.

## Testing

- Test behavior through the command entry point, `main` in `src/main.ts`. `test/harness.ts` runs it with a temporary home and env.
- Replace only the outside programs at the boundary, such as the real `claude`. Tests must not touch a real Claude sign-in, the real `~/.claude` or the real profile config.
- Keep client and employer names out of the code and tests. Use made-up profile names such as `work` and `client-a`.

## Dependencies

- Take no tool, package, or action release younger than 7 days. `mise.toml` enforces this for tools and `bunfig.toml` for packages. No tool checks actions; the comments in `.github/workflows/ci.yml` state the rule.
- Pin GitHub Actions by commit, with the version in a comment. See the comments in `.github/workflows/ci.yml`.

## Runtime

- Bun-only APIs are allowed. See `docs/adr/0004-bun-compiled-binary.md`.

## Layout

- Put public functions at the top of a file and helpers at the bottom. Source: the maintainer's convention. No tool checks it.

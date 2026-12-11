import { expect, test } from "bun:test";
import type { ProfileConfig } from "../src/config.ts";
import { CcpError } from "../src/errors.ts";
import { resolveProfile } from "../src/resolve.ts";

const home = "/Users/test";

const config: ProfileConfig = {
	default: "work",
	profiles: {
		work: { org: "org-work", label: "Work" },
		"client-a": { org: "org-a", label: "Client A" },
	},
	bindings: {},
};

test("with no binding and no CLAUDE_CONFIG_DIR, the default profile wins", () => {
	expect(
		resolveProfile({ config, env: {}, cwd: `${home}/src/anything`, home }),
	).toEqual({ kind: "profile", name: "work" });
});

test.each([
	["the bound directory itself", `${home}/src/client-a`],
	["a directory below it", `${home}/src/client-a/app/web`],
])("a binding covers %s", (_, cwd) => {
	const bound = { ...config, bindings: { "src/client-a": "client-a" } };

	expect(resolveProfile({ config: bound, env: {}, cwd, home })).toEqual({
		kind: "profile",
		name: "client-a",
	});
});

test("the longest matching binding wins, whatever order the config lists them", () => {
	const nested = {
		...config,
		bindings: { src: "client-a", "src/client-a/sub": "work" },
	};

	expect(
		resolveProfile({
			config: nested,
			env: {},
			cwd: `${home}/src/client-a/sub/app`,
			home,
		}),
	).toEqual({ kind: "profile", name: "work" });
	expect(
		resolveProfile({
			config: nested,
			env: {},
			cwd: `${home}/src/client-a/other`,
			home,
		}),
	).toEqual({ kind: "profile", name: "client-a" });
});

test("a CLAUDE_CONFIG_DIR set to a profile's directory beats any binding", () => {
	const bound = { ...config, bindings: { src: "work" } };

	expect(
		resolveProfile({
			config: bound,
			env: { CLAUDE_CONFIG_DIR: `${home}/.claude-profiles/client-a` },
			cwd: `${home}/src/app`,
			home,
		}),
	).toEqual({ kind: "profile", name: "client-a" });
});

test.each([
	["the shared ~/.claude", `${home}/.claude`],
	["a scratch directory", "/tmp/claude-test"],
	[
		"a profile directory the config doesn't list",
		`${home}/.claude-profiles/gone`,
	],
])("a CLAUDE_CONFIG_DIR set to %s passes through", (_, dir) => {
	expect(
		resolveProfile({
			config,
			env: { CLAUDE_CONFIG_DIR: dir },
			cwd: `${home}/src/app`,
			home,
		}),
	).toEqual({ kind: "passthrough" });
});

test("a default that names no listed profile is an error naming it", () => {
	const broken = { ...config, default: "missing" };

	expect(() =>
		resolveProfile({ config: broken, env: {}, cwd: `${home}/src`, home }),
	).toThrow(
		new CcpError("the default profile 'missing' is not in config.toml"),
	);
});

test("a binding that names no listed profile is an error naming it and its directory", () => {
	const broken = { ...config, bindings: { "src/old": "missing" } };

	expect(() =>
		resolveProfile({ config: broken, env: {}, cwd: `${home}/src/old`, home }),
	).toThrow(
		new CcpError(
			"the binding for ~/src/old names profile 'missing', which is not in config.toml",
		),
	);
});

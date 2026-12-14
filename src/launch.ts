import { constants } from "node:fs";
import { access, realpath } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import type { ProfileConfig } from "./config.ts";
import { isListed, loadConfig, profileConfigDir } from "./config.ts";
import type { Context } from "./context.ts";
import { CcpError } from "./errors.ts";
import { profileDir, resolveProfile } from "./resolve.ts";
import { withOverlay } from "./settings.ts";

/**
 * Env vars that beat a saved login, so ccp drops them. Source: "Authentication
 * precedence" in Claude Code's authentication docs.
 */
const loginOverrides = [
	"CLAUDE_CODE_USE_BEDROCK",
	"CLAUDE_CODE_USE_VERTEX",
	"CLAUDE_CODE_USE_FOUNDRY",
	"ANTHROPIC_AUTH_TOKEN",
	"ANTHROPIC_API_KEY",
	"CLAUDE_CODE_OAUTH_TOKEN",
	"ANTHROPIC_PROFILE",
	"ANTHROPIC_FEDERATION_RULE_ID",
	"ANTHROPIC_ORGANIZATION_ID",
];

/**
 * Runs `args` as a command under profile `name`. With no command, or with
 * `claude`, it runs the real `claude` with the profile's overlay.
 */
export async function launchProfile(
	name: string,
	args: string[],
	ctx: Context,
): Promise<number> {
	const home = homeOf(ctx);
	const config = await loadConfig(home, ctx.machineName);
	if (!isListed(config, name)) {
		throw new CcpError(`no profile '${name}' in config.toml`);
	}
	const [command = "claude", ...commandArgs] = args;
	if (command === "claude") {
		return execClaude(home, config, name, commandArgs, ctx);
	}
	const path = command.includes("/") ? command : await findOnPath(command, ctx);
	return ctx.exec(path, commandArgs, profileEnv(ctx, home, name, config));
}

/**
 * Runs as the `claude` shim: picks the profile for this start, then runs the
 * real `claude` under it. A CLAUDE_CONFIG_DIR outside the profiles passes
 * through untouched.
 */
export async function runShim(args: string[], ctx: Context): Promise<number> {
	const home = homeOf(ctx);
	const config = await loadConfig(home, ctx.machineName);
	const cwd = await spelledUnderHome(ctx.cwd, home);
	const resolution = resolveProfile({ config, env: ctx.env, cwd, home });
	if (resolution.kind === "passthrough") {
		const claude = await findOnPath("claude", ctx);
		return ctx.exec(claude, args, definedOnly(ctx.env));
	}
	return execClaude(home, config, resolution.name, args, ctx);
}

/** HOME from ccp's env. */
export function homeOf(ctx: Context): string {
	const home = ctx.env.HOME;
	if (!home) throw new CcpError("HOME is not set");
	return resolve(home);
}

async function execClaude(
	home: string,
	config: ProfileConfig,
	name: string,
	args: string[],
	ctx: Context,
): Promise<number> {
	const claude = await findOnPath("claude", ctx);
	const overlay = await overlayPath(home, name);
	return ctx.exec(
		claude,
		await withOverlay(overlay, args, profileDir(home, name)),
		profileEnv(ctx, home, name, config),
	);
}

/**
 * `cwd` spelled through `home` when it lies under home's resolved path, so it
 * can match bindings. process.cwd() gives the resolved path, while HOME may run
 * through a symlink, such as macOS's /var to /private/var.
 */
export async function spelledUnderHome(
	cwd: string,
	home: string,
): Promise<string> {
	const realHome = await realpath(home).catch(() => home);
	if (cwd === realHome) return home;
	if (cwd.startsWith(`${realHome}/`)) return home + cwd.slice(realHome.length);
	return cwd;
}

/** The first executable `name` in PATH that isn't a ccp binary, such as a shim. */
async function findOnPath(name: string, ctx: Context): Promise<string> {
	const self = await realpath(ctx.self);
	for (const dir of (ctx.env.PATH ?? "").split(":").filter(Boolean)) {
		const path = join(dir, name);
		if (!(await isExecutable(path))) continue;
		// Another ccp copy's shim would exec back into a shim, never reaching claude.
		const real = await realpath(path);
		if (real === self || basename(real) === "ccp") continue;
		return path;
	}
	throw new CcpError(`${name} is not on PATH`);
}

async function overlayPath(
	home: string,
	name: string,
): Promise<string | undefined> {
	const path = join(profileConfigDir(home), "overlays", `${name}.json`);
	return (await Bun.file(path).exists()) ? path : undefined;
}

function profileEnv(
	ctx: Context,
	home: string,
	name: string,
	config: ProfileConfig,
): Record<string, string> {
	const entry = config.profiles[name];
	const inherited = Object.fromEntries(
		Object.entries(ctx.env).filter(([key]) => !loginOverrides.includes(key)),
	);
	const env: Record<string, string | undefined> = {
		...inherited,
		CLAUDE_CONFIG_DIR: profileDir(home, name),
		CCP_PROFILE: name,
		CCP_EXPECTED_ORG: entry?.org,
		CCP_LABEL: entry?.label,
		CCP_COLOR: entry?.color,
	};
	return definedOnly(env);
}

function definedOnly(
	env: Record<string, string | undefined>,
): Record<string, string> {
	return Object.fromEntries(
		Object.entries(env).filter(
			(pair): pair is [string, string] => pair[1] !== undefined,
		),
	);
}

async function isExecutable(path: string): Promise<boolean> {
	try {
		await access(path, constants.X_OK);
		return true;
	} catch {
		return false;
	}
}

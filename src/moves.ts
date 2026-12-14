import { relative, resolve } from "node:path";
import { addConfigEntry } from "./bind.ts";
import { isListed, type ProfileConfig } from "./config.ts";
import { CcpError } from "./errors.ts";
import { isAtOrBelow, projectDirName, renamedFolder } from "./records.ts";
import { profileForDir } from "./resolve.ts";

/** One move from config.toml, with both paths absolute. */
export interface Step {
	from: string;
	to: string;
	profile: string;
}

/** Where the records of one path belong: a profile, and the path they take there. */
export interface Route {
	profile: string;
	path: string;
}

/**
 * Where records made in a directory belong. A move at or above the directory
 * wins over any binding, and moves chain: A → B, then B → C, sends A to C.
 */
export function routeFor(
	config: ProfileConfig,
	home: string,
): (dir: string) => Route {
	const moves = movesOf(config, home);
	return (dir) => {
		const chain = chainFor(moves, dir);
		const last = chain.at(-1);
		if (last === undefined) {
			return { profile: profileForDir(config, dir, home), path: dir };
		}
		return { profile: last.profile, path: movedPath(chain, dir) };
	};
}

/**
 * The moves in config.toml, with absolute paths. Throws when an entry, which
 * people may edit by hand, isn't a table of a `to` path and a listed profile.
 */
export function movesOf(config: ProfileConfig, home: string): Step[] {
	return Object.entries(config.moves ?? {}).map(([from, move]) => {
		const entry = `${JSON.stringify(from)} under [moves] in config.toml`;
		const { to, profile }: { to?: unknown; profile?: unknown } =
			typeof move === "object" && move !== null ? move : {};
		if (typeof to !== "string" || typeof profile !== "string") {
			throw new CcpError(
				`${entry} needs a table like { to = "<path>", profile = "<name>" }`,
			);
		}
		if (!isListed(config, profile)) {
			throw new CcpError(
				`${entry} names profile '${profile}', which isn't listed`,
			);
		}
		return { from: resolve(home, from), to: resolve(home, to), profile };
	});
}

/** The moves that records made at `path` follow, in order. */
export function chainFor(moves: Step[], path: string): Step[] {
	return follow(
		moves,
		path,
		(step, at) => isAtOrBelow(at, step.from),
		(step, at) => step.to + at.slice(step.from.length),
	);
}

/**
 * The moves that a project dir named `name` follows, matched by name for a
 * dir whose transcripts record no cwd. With `exact`, a name matches only the
 * move's own dir; otherwise it also matches the names of dirs below it.
 */
export function chainForName(
	moves: Step[],
	name: string,
	exact: boolean,
): Step[] {
	return follow(
		moves,
		name,
		(step, at) => {
			const encoded = projectDirName(step.from);
			return at === encoded || (!exact && at.startsWith(`${encoded}-`));
		},
		(step, at) => renamedFolder(at, step),
	);
}

/** `path` after each move in `chain`. */
export function movedPath(chain: Step[], path: string): string {
	return chain.reduce(
		(at, step) =>
			isAtOrBelow(at, step.from) ? step.to + at.slice(step.from.length) : at,
		path,
	);
}

/** The project dir name `name` takes after each move in `chain`. */
export function movedFolder(chain: Step[], name: string): string {
	return chain.reduce((at, step) => renamedFolder(at, step), name);
}

/**
 * Adds the move of `from` to `to` in `profile` to config.toml, after
 * `checkNewMove`. Call it before anything moves.
 */
export async function recordMove(
	config: ProfileConfig,
	home: string,
	step: Step,
): Promise<void> {
	checkNewMove(config, home, step);
	const key = homeRelative(step.from, home);
	const move = { to: homeRelative(step.to, home), profile: step.profile };
	await addConfigEntry(home, "moves", key, move, config.moves ?? {});
}

/**
 * Throws unless config.toml can record the move of `from` to `to`. It refuses
 * a move that would close a loop. It also refuses a move onto a path that a
 * recorded move left, or one that holds or lies within it, since migrate
 * would send the moved records on through that older move.
 */
export function checkNewMove(
	config: ProfileConfig,
	home: string,
	step: Step,
): void {
	const failure = `can't move records from ${step.from} to ${step.to}`;
	const others = movesOf(config, home).filter((m) => m.from !== step.from);
	try {
		chainFor([...others, step], step.from);
	} catch {
		throw new CcpError(
			`${failure}: a move in config.toml leads back to ${step.from}, so the moves would loop; nothing moved`,
		);
	}
	for (const other of others) {
		// A move that keeps the path ends the chain, so a move above it can't take it on.
		const kept = step.to === step.from && isAtOrBelow(step.to, other.from);
		const overlaps =
			isAtOrBelow(step.to, other.from) || isAtOrBelow(other.from, step.to);
		if (overlaps && !kept) {
			throw new CcpError(
				`${failure}: config.toml records a move of ${other.from}, so migrate would send them on to ${other.to}; if that move is over, delete ${JSON.stringify(homeRelative(other.from, home))} under [moves] first; nothing moved`,
			);
		}
	}
}

/**
 * The moves that `start` follows. Each step takes the move with the longest
 * matching path. A move that keeps the path ends the chain, since the moves
 * of shorter paths above it don't apply. Throws when the moves loop.
 */
function follow<T>(
	moves: Step[],
	start: T,
	covers: (step: Step, at: T) => boolean,
	next: (step: Step, at: T) => T,
): Step[] {
	const chain: Step[] = [];
	let at = start;
	for (;;) {
		let best: Step | undefined;
		for (const step of moves) {
			if (!covers(step, at)) continue;
			if (best === undefined || step.from.length > best.from.length) {
				best = step;
			}
		}
		if (best === undefined) return chain;
		if (chain.includes(best)) {
			throw new CcpError(`the moves in config.toml loop through ${best.from}`);
		}
		chain.push(best);
		if (best.to === best.from) return chain;
		at = next(best, at);
	}
}

/** `path` relative to home when it lies below it, as bindings write it. */
function homeRelative(path: string, home: string): string {
	return isAtOrBelow(path, home) ? relative(home, path) : path;
}

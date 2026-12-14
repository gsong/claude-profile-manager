import { relative, resolve } from "node:path";
import { addConfigEntry } from "./bind.ts";
import type { ProfileConfig } from "./config.ts";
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

/** The moves in config.toml, with absolute paths. */
export function movesOf(config: ProfileConfig, home: string): Step[] {
	return Object.entries(config.moves ?? {}).map(([from, move]) => ({
		from: resolve(home, from),
		to: resolve(home, move.to),
		profile: move.profile,
	}));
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
 * Adds the move of `from` to `to` in `profile` to config.toml. It refuses a
 * move that would close a loop, so call it before anything moves.
 */
export async function recordMove(
	config: ProfileConfig,
	home: string,
	step: Step,
): Promise<void> {
	const key = homeRelative(step.from, home);
	const move = { to: homeRelative(step.to, home), profile: step.profile };
	const moves = { ...config.moves, [key]: move };
	try {
		chainFor(movesOf({ ...config, moves }, home), step.from);
	} catch {
		throw new CcpError(
			`can't move records from ${step.from} to ${step.to}: a move in config.toml leads back to ${step.from}, so the moves would loop; nothing moved`,
		);
	}
	await addConfigEntry(home, "moves", key, move, config.moves ?? {});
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

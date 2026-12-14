/**
 * This Mac's name: `scutil --get LocalHostName`, or `hostname -s` when scutil
 * gives none.
 */
export function localMachineName(): string {
	return (
		firstLine(["scutil", "--get", "LocalHostName"]) ??
		firstLine(["hostname", "-s"]) ??
		""
	);
}

/** The trimmed stdout of `command`, or undefined when it fails or prints nothing. */
function firstLine(command: string[]): string | undefined {
	try {
		const result = Bun.spawnSync(command, { stderr: "ignore" });
		const text = result.stdout.toString().trim();
		return result.success && text !== "" ? text : undefined;
	} catch {
		return undefined;
	}
}

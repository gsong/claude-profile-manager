/** A failure ccp explains in one line on stderr. ccp exits 1. */
export class CcpError extends Error {
	override name = "CcpError";
}

/** A wrong command or argument. ccp exits 2 and points at --help. */
export class UsageError extends Error {
	override name = "UsageError";
}

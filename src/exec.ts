import { dlopen, FFIType, ptr } from "bun:ffi";
import { basename } from "node:path";
import { CcpError } from "./errors.ts";

/**
 * Replaces this process with the program at `path`, through libc's execve.
 * The program keeps ccp's process id, terminal and signals, so ccp needs no
 * signal forwarding. It returns only by throwing, when the program can't start.
 */
export function execve(
	path: string,
	args: string[],
	env: Record<string, string>,
): number {
	const libc = dlopen("libc.dylib", {
		execve: {
			args: [FFIType.ptr, FFIType.ptr, FFIType.ptr],
			returns: FFIType.i32,
		},
	});
	// Holds every C string until execve runs, so none is freed early.
	const strings: Buffer[] = [];
	const cString = (text: string) => {
		const buffer = Buffer.from(`${text}\0`);
		strings.push(buffer);
		return buffer;
	};
	const cArray = (items: string[]) => {
		const pointers = new BigUint64Array(items.length + 1);
		items.forEach((item, index) => {
			pointers[index] = BigInt(ptr(cString(item)));
		});
		return pointers;
	};
	const argv = cArray([basename(path), ...args]);
	const envp = cArray(
		Object.entries(env).map(([key, value]) => `${key}=${value}`),
	);
	libc.symbols.execve(ptr(cString(path)), ptr(argv), ptr(envp));
	throw new CcpError(`could not start ${path}`);
}

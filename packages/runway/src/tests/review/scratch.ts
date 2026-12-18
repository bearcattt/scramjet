import { homedir } from "node:os";
import { join } from "node:path";

/**
 * Root the review probes write their scratch files to.
 *
 * The probes were written on one machine and hard-coded its home directory,
 * which made every `RUNWAY_REVIEW=1` run crash on import anywhere else. The
 * default mirrors the old layout under the current user's home; set
 * SJREVIEW_DIR to put it somewhere else.
 */
export const SCRATCH =
	process.env.SJREVIEW_DIR ?? join(homedir(), ".cache", "sjreview");

/** Resolve a probe path written against the old fixed root. */
const OLD = "/home/velzie/.cache/sjreview";

export function scratch(path: string): string {
	return path.startsWith(OLD) ? SCRATCH + path.slice(OLD.length) : path;
}

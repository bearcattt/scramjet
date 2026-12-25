// wisp-js ships plain JavaScript with no type declarations; this covers the
// one entry point the bootstrap server uses.
declare module "@mercuryworkshop/wisp-js/server" {
	import type { IncomingMessage } from "node:http";
	import type { Duplex } from "node:stream";

	export const server: {
		routeRequest(
			req: IncomingMessage,
			socket: Duplex,
			head: Buffer,
			connOptions?: Record<string, unknown>,
		): void;
	};
}

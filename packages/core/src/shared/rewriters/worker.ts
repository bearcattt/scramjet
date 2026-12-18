import { flagEnabled, ScramjetContext } from "@/shared";
import { rewriteJs } from "@rewriters/js";
import { URLMeta } from "@rewriters/url";
import {
	String_indexOf,
	String_substring,
	TextDecoder_decode,
} from "@/shared/snapshot";
import { base64Encode } from "@/shared/util";

export function rewriteWorkers(
	js: string | Uint8Array,
	url: string,
	context: ScramjetContext,
	meta: URLMeta,
	isModule: boolean,
) {
	const script = (script: string) => {
		if (isModule) {
			return `import "${script}"\n`;
		}
		return `importScripts("${script}");\n`;
	};
	const b64 = (script: string) =>
		`data:text/javascript;charset=utf-8;base64,${base64Encode(script)}`;
	let str = context.interface.getWorkerInjectScripts(meta, isModule, script);

	let rewritten = rewriteJs(js, url, context, meta, isModule);
	if (typeof rewritten !== "string") {
		rewritten = TextDecoder_decode(rewritten);
	}

	if (flagEnabled("encapsulateWorkers", context)) {
		// The page's own sourceURL is its debugging name and a sourceMappingURL
		// has to stay the last comment or its map is not found - either way,
		// appending ours would take something away. Only the tail can hold a
		// source comment, so a bounded look is enough.
		const tail =
			rewritten.length > 2048
				? String_substring(rewritten, rewritten.length - 2048)
				: rewritten;
		if (
			String_indexOf(tail, "sourceURL=") === -1 &&
			String_indexOf(tail, "sourceMappingURL=") === -1
		) {
			rewritten += `\n//# sourceURL=${url}`;
		}
		str += script(b64(rewritten as string));
	} else {
		str += rewritten;
	}
	return str;
}

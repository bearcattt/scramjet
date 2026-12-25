import { ManagedPlugin } from "@mercuryworkshop/scramjet-controller";
import type { Frame } from "@mercuryworkshop/scramjet-controller";

export type UrlWatcherOptions = {};

/**
 * Runs a callback whenever the URL of a Frame changes.
 * Includes hash changes and history.pushState/replaceState.
 * For only true navigation events, use the Frame.hooks.init.post hook.
 */
export class UrlWatcherPlugin extends ManagedPlugin {
	constructor(
		private onUrlChange: (url: string) => void,
		private options: UrlWatcherOptions = {}
	) {
		super("url-watcher", []);
	}

	install(frame: Frame): void {
		this.tap(frame.hooks.init.post, (context) => {
			if (!context.isTopLevel) return;

			let lastUrl = "";

			const notify = (url?: string) => {
				const href = url ?? context.client.url.href;
				if (href === lastUrl) return;
				lastUrl = href;
				this.onUrlChange(href);
			};

			notify();

			this.tap(context.client.hooks.lifecycle.navigate, (_context, props) => {
				notify(props.url);
			});

			// a navigate already fired by `location.hash` is deduped by `notify`;
			// this listener is what catches the browser's own hash navigations
			// (anchor clicks, back/forward) that no intercepted setter saw
			context.window.addEventListener("hashchange", () => notify(), {
				capture: true,
			});
			// back/forward across pushState entries changes the URL without a
			// hashchange (or without either, for same-path traversal)
			context.window.addEventListener("popstate", () => notify(), {
				capture: true,
			});
		});
	}
}

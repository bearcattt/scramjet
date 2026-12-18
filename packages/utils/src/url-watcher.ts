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
		private options: UrlWatcherOptions = {},
	) {
		super("url-watcher", []);
	}

	install(frame: Frame): void {
		this.tap(frame.hooks.init.post, (context) => {
			if (!context.isTopLevel) return;

			// A hash change is reported twice - once by the lifecycle hook and
			// once by the window event - so only a URL that actually changed is
			// passed on.
			let last: string | undefined;
			const notify = (url = context.client.url.href) => {
				if (url === last) return;
				last = url;
				this.onUrlChange(url);
			};

			notify();

			this.tap(context.client.hooks.lifecycle.navigate, (_context, props) => {
				notify(props.url);
			});

			context.window.addEventListener("hashchange", () => notify(), {
				capture: true,
			});
		});
	}
}

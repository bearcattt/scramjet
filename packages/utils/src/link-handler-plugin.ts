import { ManagedPlugin } from "@mercuryworkshop/scramjet-controller";
import type { Frame } from "@mercuryworkshop/scramjet-controller";
import type { AddAlwaysLastEventListener } from "./alwaysLastBubble";
import { EventHandlerPlugin } from "./event-handler-plugin";

export type LinkHandlerPluginOptions = {};

/**
 * Intercepts anchor clicks and middle-clicks so they open in a new tab via a
 * callback instead of the browser default. Requires {@link EventHandlerPlugin}
 * on the same frame.
 */
export class LinkHandlerPlugin extends ManagedPlugin {
	constructor(
		private onNewTab: (url: string) => void,
		private options: LinkHandlerPluginOptions = {}
	) {
		super("link-handler", ["event-handler"]);
	}

	install(frame: Frame): void {
		this.tap(
			frame.hooks.init.post,
			(context) => {
				const eventHandler = frame.plugins.find(
					(p): p is EventHandlerPlugin => p.name === "event-handler"
				)!;
				const attached = new WeakSet<HTMLAnchorElement>();
				const attachAnchorListeners = (node: HTMLAnchorElement) => {
					if (attached.has(node)) return;
					attached.add(node);

					const openInNewTab = () => {
						this.onNewTab(node.href);
					};

					eventHandler.addEventListener(node, "click", (e: MouseEvent) => {
						if (e.button !== 0) return;
						e.preventDefault();
						e.stopPropagation();
						e.stopImmediatePropagation();
						openInNewTab();
					});

					eventHandler.addEventListener(node, "auxclick", (e: MouseEvent) => {
						if (e.button !== 1) return;
						e.preventDefault();
						e.stopPropagation();
						e.stopImmediatePropagation();
						openInNewTab();
					});
				};

				const attachTree = (added: Node) => {
					const element = added as Element;
					if (element.nodeType !== 1) return;
					if (element.localName === "a") {
						attachAnchorListeners(element as HTMLAnchorElement);
					}
					const nested = element.querySelectorAll?.("a");
					if (nested) {
						nested.forEach((a: Element) =>
							attachAnchorListeners(a as HTMLAnchorElement)
						);
					}
				};

				const attachAll = () => {
					context.window.document
						.querySelectorAll("a")
						.forEach((a: Element) =>
							attachAnchorListeners(a as HTMLAnchorElement)
						);
				};

				const anchorObserver = new MutationObserver((mutations) => {
					mutations.forEach((mutation) => {
						// https://issues.chromium.org/issues/440360422
						setTimeout(() => {
							mutation.addedNodes.forEach(attachTree);
						}, 2000);
					});
				});
				// the frame's document, not the controller page's
				anchorObserver.observe(context.window.document, {
					childList: true,
					subtree: true,
				});

				context.window.addEventListener("load", attachAll);
				attachAll();
			},
			{ after: ["event-handler"] }
		);
	}
}

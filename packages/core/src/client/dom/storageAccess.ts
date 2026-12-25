/**
 * Storage Access API.
 *
 * Scramjet already gives every site its own cookie jar and storage namespaces,
 * so the page is effectively first-party within the proxy. Native Chrome runs
 * the embedded-frame permission checks against the proxy iframe instead and
 * rejects `requestStorageAccess()` with `NotAllowedError: Permission denied`.
 * Answer as the site's own top-level storage: access is present and granted.
 *
 * https://privacycg.github.io/storage-access/
 * https://developer.mozilla.org/docs/Web/API/Document/requestStorageAccess
 */

import { ScramjetClient } from "@client/index";
import { Arguments, Returns } from "@client/webidl";

export default function (client: ScramjetClient) {
	client.Intercept(class extends Document {
		@Arguments()
		@Returns("Promise<boolean>")
		async hasStorageAccess(): Promise<boolean> {
			void super.URL;

			return true;
		}

		@Arguments()
		@Returns("Promise<undefined>")
		async requestStorageAccess(): Promise<void> {
			void super.URL;
		}

		@Arguments("USVString")
		@Returns("Promise<undefined>")
		async requestStorageAccessFor(_origin: string): Promise<void> {
			void super.URL;
		}
	});
}

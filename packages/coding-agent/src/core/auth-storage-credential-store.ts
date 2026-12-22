/**
 * Writable `CredentialStore` view over the CLI's `AuthStorage` (auth.json).
 *
 * `AuthStorage` uses a synchronous `get`/`set`/`remove` API; this adapter exposes the async
 * `CredentialStore` shape the model runtime expects, delegating writes through `set`/`remove`.
 */

import type { AuthOperationOptions, Credential, CredentialInfo, CredentialStore } from "@earendil-works/pi-ai";
import type { AuthStorage } from "./auth-storage.ts";

export class AuthStorageCredentialStore implements CredentialStore {
	private readonly storage: AuthStorage;

	constructor(storage: AuthStorage) {
		this.storage = storage;
	}

	async read(providerId: string, options?: AuthOperationOptions): Promise<Credential | undefined> {
		options?.signal?.throwIfAborted();
		return this.storage.get(providerId) as Credential | undefined;
	}

	async list(options?: AuthOperationOptions): Promise<readonly CredentialInfo[]> {
		options?.signal?.throwIfAborted();
		return this.storage.list().map((providerId) => ({
			providerId,
			type: this.storage.get(providerId)?.type ?? "api_key",
		}));
	}

	async modify(
		providerId: string,
		fn: (current: Credential | undefined) => Promise<Credential | undefined>,
		options?: AuthOperationOptions,
	): Promise<Credential | undefined> {
		options?.signal?.throwIfAborted();
		const next = await fn(this.storage.get(providerId) as Credential | undefined);
		if (next === undefined) return undefined;
		this.storage.set(providerId, next as never);
		return next;
	}

	async delete(providerId: string, options?: AuthOperationOptions): Promise<void> {
		options?.signal?.throwIfAborted();
		this.storage.remove(providerId);
	}
}

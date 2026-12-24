import "ws";

declare module "ws" {
	interface ClientOptions {
		headers?: Record<string, string>;
		autoPong?: boolean;
	}
}

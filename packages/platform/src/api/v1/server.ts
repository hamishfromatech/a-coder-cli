// Server-only API v1 (`@earendil-works/a-coder-platform/v1/server`): the HTTP registry plugins contribute routes,
// sockets and host rules to, and the kit's sign-ins.

export { SignIns } from "@earendil-works/chord/app";
export type {
	HttpContribution,
	HttpRequest,
	HttpResponse,
	HttpRoute,
	HttpRouteOptions,
} from "@earendil-works/chord/http";
export { Http } from "@earendil-works/chord/http";

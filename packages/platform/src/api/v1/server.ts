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
export type { SqliteDatabase, SqliteExecutor, SqliteValue } from "@earendil-works/chord/sqlite";
export { openNodeSqliteDatabase } from "@earendil-works/chord/sqlite/node";
export { registerEngineModules } from "../../config.ts";
export {
	buildScheduledPrompt,
	CRON_JOB_KIND,
	type CronModel,
	type CronSchedule,
	describeSchedule,
	nextRunAt,
	type ParsedCronJob,
	parseCronJob,
	parseCronSchedule,
} from "../../cron-scheduler.ts";
export {
	type CronRevision,
	type CronRevisionConfig,
	type CronRun,
	type CronRunStatus,
	CronStateStore,
} from "../../cron-state.ts";

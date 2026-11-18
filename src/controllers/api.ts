import { Request, Response } from "express";
import { Types } from "mongoose";
import ApiLog from "../models/apilogs.model";
import LogSummary from "../models/logsummary.model";
import os from "os";
import {
	buildDateFilter,
	buildDateLabels,
	buildRangeLabels,
	getStartDateFromTimeRange,
	getStartDateFromWindow,
	TIME_WINDOWS,
} from "../utils/query-helpers";
import { handleError, handleTimeoutError } from "../utils/error-handlers";
import { hydrateLog } from "../core/blobs";
import { buildLogQuery, escapeRegex, LogSearchParams, parseSearchParams, SearchError } from "../core/search";
import { deleteLogs, deleteSummaries, statsSource } from "../core/retention";
import { maskOldLogsStatus, parseExtraFields, startMaskOldLogs } from "../core/maintenance";
import { maskOverview, MaskSettingsError, saveMaskSettings } from "../core/masking";
import {
	EXPORT_CONTENT_TYPES,
	EXPORT_FORMATS,
	ExportFormat,
	exportFileName,
	exportLogs,
	ExportUnavailableError,
	loadSqlite,
} from "../core/export";

/** Search params from the query string; the v2 `date` + `time` params still work. */
const searchParamsFrom = (query: Request["query"]): LogSearchParams => {
	const params = parseSearchParams(query as Record<string, unknown>);
	if (!params.from && typeof query.date === "string") {
		const legacy = buildDateFilter(query.date, query.time) as { date?: { $gte: Date; $lt?: Date } };
		if (legacy.date) {
			params.from = legacy.date.$gte.toISOString();
			if (legacy.date.$lt) params.to = legacy.date.$lt.toISOString();
		}
	}
	return params;
};

const handleSearchError = (error: unknown, res: Response, context: string) => {
	if (error instanceof SearchError) return res.status(400).json({ message: error.message });
	if (!handleTimeoutError(error, res)) handleError(error, res, context);
};

const LIST_FIELDS = { method: 1, endpoint: 1, status: 1, date: 1, responseTime: 1, ip: 1, _id: 1 };
const PAGE_SIZE = 50;

/** A position in the list: the date and id of a row, as `<ISO date>_<id>`. */
const toCursor = (log: { date: Date; _id: unknown }) => `${new Date(log.date).toISOString()}_${String(log._id)}`;

const parseCursor = (value: unknown) => {
	if (typeof value !== "string") return null;
	const cut = value.lastIndexOf("_");
	const date = new Date(value.slice(0, cut));
	const id = value.slice(cut + 1);
	if (cut < 0 || isNaN(date.getTime()) || !Types.ObjectId.isValid(id)) return null;
	return { date, id: new Types.ObjectId(id) };
};

/**
 * Newest first, 50 at a time. `before` (older) and `after` (newer) take a row's
 * cursor, so paging stays fast at any depth and has no page limit.
 */
export const getLogs = async (req: Request, res: Response) => {
	const limit = Math.min(Math.max(Number(req.query.limit) || PAGE_SIZE, 1), PAGE_SIZE);
	const before = parseCursor(req.query.before);
	const after = before ? null : parseCursor(req.query.after);

	try {
		const { filter, usesText } = await buildLogQuery(searchParamsFrom(req.query));
		const cursor = before || after;
		const op = before ? "$lt" : "$gt";
		const position = cursor
			? { $or: [{ date: { [op]: cursor.date } }, { date: cursor.date, _id: { [op]: cursor.id } }] }
			: null;
		const dir = after ? 1 : -1;

		const rows = await ApiLog.find(position ? { $and: [filter, position] } : filter, LIST_FIELDS)
			.sort({ date: dir, _id: dir })
			.limit(limit + 1)
			.maxTimeMS(10000)
			.lean();
		const more = rows.length > limit;
		const logs = rows.slice(0, limit);
		if (after) logs.reverse();

		// Exact counts are skipped for text searches, which can't use an index.
		let total: number | null = null;
		if (!usesText) {
			try {
				total = await ApiLog.countDocuments(filter).maxTimeMS(8000);
			} catch (countError: any) {
				if (countError.code !== 50 && countError.codeName !== "MaxTimeMSExpired") throw countError;
			}
		}

		const hasOlder = after ? true : more;
		const hasNewer = before ? true : after ? more : false;
		res.json({
			logs,
			total,
			estimated: total === null,
			older: hasOlder && logs.length ? toCursor(logs[logs.length - 1]) : null,
			newer: hasNewer && logs.length ? toCursor(logs[0]) : null,
		});
	} catch (error) {
		handleSearchError(error, res, "getLogs");
	}
};

/** How many logs match, e.g. before deleting them. `null` when counting takes too long. */
export const countLogs = async (req: Request, res: Response) => {
	try {
		const { filter } = await buildLogQuery(searchParamsFrom(req.query));
		const count = await ApiLog.countDocuments(filter)
			.maxTimeMS(20000)
			.catch((err: any) => {
				if (err.code === 50 || err.codeName === "MaxTimeMSExpired") return null;
				throw err;
			});
		res.json({ count });
	} catch (error) {
		handleSearchError(error, res, "countLogs");
	}
};

export const getLogById = async (req: Request, res: Response) => {
	const { id } = req.params;

	try {
		const log = await ApiLog.findById(id).lean();
		if (!log) return res.status(404).json({ message: "Log not found" });
		res.json({ log: await hydrateLog(log) });
	} catch (error) {
		handleError(error, res, "getLogById");
	}
};

/** Charts over long ranges add up many logs; give them time on remote databases. */
const STATS_MAX_MS = 20000;

/** A custom chart range from ISO `from` (and optional `to`); null when not given. */
const customRange = (query: Request["query"]) => {
	const date = (key: string) => {
		const value = query[key];
		return typeof value === "string" && !isNaN(Date.parse(value)) ? new Date(value) : undefined;
	};
	const from = date("from");
	return from ? { from, to: date("to") } : null;
};

// All chart endpoints read logs AND the hourly summaries kept from deleted logs.
// Each takes `from`/`to` for a custom range, or its older preset parameter.
export const getMetrics = async (req: Request, res: Response) => {
	try {
		const custom = customRange(req.query);
		const startDate = custom?.from ?? getStartDateFromTimeRange((req.query.timeRange as string) || "24h");

		const [result] = await ApiLog.aggregate([
			...statsSource(startDate, custom?.to),
			{
				$facet: {
					totals: [
						{
							$group: {
								_id: null,
								totalRequests: { $sum: "$n" },
								totalTime: { $sum: "$t" },
								errorCount: { $sum: { $cond: [{ $gte: ["$status", 400] }, "$n", 0] } },
							},
						},
					],
					slowEndpoints: [
						{ $group: { _id: "$endpoint", totalTime: { $sum: "$t" }, count: { $sum: "$n" } } },
						{ $match: { count: { $gte: 3 } } },
						{ $project: { avgTime: { $divide: ["$totalTime", "$count"] }, count: 1 } },
						{ $sort: { avgTime: -1 } },
						{ $limit: 5 },
					],
				},
			},
		])
			.option({ maxTimeMS: STATS_MAX_MS })
			.allowDiskUse(true);

		const totals = result?.totals[0] || { totalRequests: 0, totalTime: 0, errorCount: 0 };
		res.json({
			totalRequests: totals.totalRequests,
			avgResponseTime: totals.totalRequests ? totals.totalTime / totals.totalRequests : 0,
			slowEndpoints: result?.slowEndpoints || [],
			errorCount: totals.errorCount,
		});
	} catch (error) {
		handleError(error, res, "getMetrics");
	}
};

export const getStatusDistribution = async (req: Request, res: Response) => {
	try {
		const custom = customRange(req.query);
		const endpoint = typeof req.query.endpoint === "string" ? req.query.endpoint.trim() : "";

		const distribution = await ApiLog.aggregate([
			...statsSource(custom?.from ?? getStartDateFromWindow("7d"), custom?.to),
			...(endpoint ? [{ $match: { endpoint: { $regex: escapeRegex(endpoint), $options: "i" } } }] : []),
			{ $group: { _id: "$status", count: { $sum: "$n" } } },
			{ $sort: { _id: 1 } },
		])
			.option({ maxTimeMS: STATS_MAX_MS })
			.allowDiskUse(true);

		res.json({ distribution });
	} catch (error) {
		handleError(error, res, "getStatusDistribution");
	}
};

export const getSystemStats = async (req: Request, res: Response) => {
	try {
		const totalMem = os.totalmem();
		const freeMem = os.freemem();
		const usedMem = totalMem - freeMem;
		const memUsage = (usedMem / totalMem) * 100;
		const loadAvg = os.loadavg();
		const uptime = process.uptime();
		const procMem = process.memoryUsage();
		const procMemPercent = (procMem.rss / totalMem) * 100;

		res.json({
			totalMem,
			freeMem,
			usedMem,
			memUsage,
			loadAvg,
			uptime,
			procMem,
			procMemPercent,
		});
	} catch (error) {
		handleError(error, res, "getSystemStats");
	}
};

export const getStatusTrends = async (req: Request, res: Response) => {
	try {
		const custom = customRange(req.query);
		let start: Date;
		let hourly: boolean;
		let labels: string[];
		if (custom) {
			// Hourly bars for up to 3 days, daily beyond that.
			start = custom.from;
			const end = custom.to ?? new Date();
			hourly = end.getTime() - start.getTime() <= 3 * TIME_WINDOWS["24h"];
			labels = buildRangeLabels(start, end, hourly);
		} else {
			const win = (req.query.window as string) || "7d";
			start = getStartDateFromWindow(win, "7d");
			hourly = win.endsWith("h");
			labels = buildDateLabels(win, TIME_WINDOWS[win as keyof typeof TIME_WINDOWS] ?? TIME_WINDOWS["7d"]);
		}

		const result = await ApiLog.aggregate([
			...statsSource(start, custom?.to),
			{
				$group: {
					_id: {
						bucket: { $dateToString: { format: hourly ? "%Y-%m-%dT%H:00" : "%Y-%m-%d", date: "$date" } },
						cat: {
							$cond: [
								{ $lt: ["$status", 400] },
								"success",
								{ $cond: [{ $lt: ["$status", 500] }, "client", "server"] },
							],
						},
					},
					count: { $sum: "$n" },
					time: { $sum: "$t" },
				},
			},
		])
			.option({ maxTimeMS: STATS_MAX_MS })
			.allowDiskUse(true);

		// Total requests and response time per bucket, for the average-response-time line.
		const timing: Record<string, { n: number; t: number }> = {};
		const series = {
			success: {} as Record<string, number>,
			client: {} as Record<string, number>,
			server: {} as Record<string, number>,
		};
		labels.forEach((label) => {
			series.success[label] = 0;
			series.client[label] = 0;
			series.server[label] = 0;
		});
		result.forEach((item) => {
			const { bucket, cat } = item._id as { bucket: string; cat: keyof typeof series };
			if (!(bucket in series[cat])) return;
			series[cat][bucket] = item.count;
			const slot = (timing[bucket] ??= { n: 0, t: 0 });
			slot.n += item.count;
			slot.t += item.time || 0;
		});

		res.json({
			labels,
			hourly,
			success: labels.map((d) => series.success[d]),
			client: labels.map((d) => series.client[d]),
			server: labels.map((d) => series.server[d]),
			// null where there were no requests, so the line skips the gap instead of dropping to 0
			avgMs: labels.map((d) => (timing[d]?.n ? timing[d].t / timing[d].n : null)),
		});
	} catch (error) {
		handleError(error, res, "getStatusTrends");
	}
};

export const getSlowEndpoints = async (req: Request, res: Response) => {
	try {
		const custom = customRange(req.query);
		const start = custom?.from ?? getStartDateFromWindow((req.query.window as string) || "1d", "1d");

		const slowEndpoints = await ApiLog.aggregate([
			...statsSource(start, custom?.to),
			{ $group: { _id: "$endpoint", totalTime: { $sum: "$t" }, count: { $sum: "$n" } } },
			{ $project: { avgTime: { $divide: ["$totalTime", "$count"] }, count: 1 } },
			{ $sort: { avgTime: -1 } },
			{ $limit: 5 },
		])
			.option({ maxTimeMS: STATS_MAX_MS })
			.allowDiskUse(true);

		res.json({ slowEndpoints });
	} catch (error) {
		handleError(error, res, "getSlowEndpoints");
	}
};

export const getExportFormats = (req: Request, res: Response) => {
	res.json({
		formats: EXPORT_FORMATS.map((format) => ({
			format,
			available: format !== "sqlite" || !!loadSqlite(),
		})),
	});
};

/** Download matching logs. Uses the same filters as the logs list. */
export const exportLogsHandler = async (req: Request, res: Response) => {
	const format = String(req.query.format || "csv") as ExportFormat;
	if (!EXPORT_FORMATS.includes(format)) {
		return res.status(400).json({ message: `Format must be one of: ${EXPORT_FORMATS.join(", ")}` });
	}

	try {
		const { filter } = await buildLogQuery(searchParamsFrom(req.query));
		if (format === "sqlite" && !loadSqlite()) {
			throw new ExportUnavailableError("SQLite export needs Node.js 22.5 or newer. Use CSV or JSON Lines instead.");
		}
		res.setHeader("Content-Type", EXPORT_CONTENT_TYPES[format]);
		res.setHeader("Content-Disposition", `attachment; filename="${exportFileName(format)}"`);
		// Start the download now: browsers show nothing until headers arrive, and big exports take a while.
		res.flushHeaders();
		await exportLogs(format, filter, res);
		res.end();
	} catch (error) {
		if (res.headersSent) {
			// Mid-stream failure: cut the download so it isn't mistaken for a complete file.
			res.destroy(error as Error);
			return;
		}
		if (error instanceof ExportUnavailableError) return res.status(501).json({ message: error.message });
		handleSearchError(error, res, "exportLogs");
	}
};

/**
 * Admin: delete logs matching the filters (summaries are kept). The dates must be
 * explicit (a range, or from/to) or `all: true`, so nothing is deleted by a default.
 */
export const deleteLogsHandler = async (req: Request, res: Response) => {
	try {
		const params = parseSearchParams(req.body || {});
		const hasDates = !!(params.range || params.from || params.to);
		if (!hasDates && req.body?.all !== true) {
			return res.status(400).json({ message: "Choose a date range to delete from (for example range: all), or send all: true" });
		}
		const { filter } = await buildLogQuery(hasDates ? params : { ...params, range: "all" });
		const result = await deleteLogs(filter);
		res.json(result);
	} catch (error) {
		handleSearchError(error, res, "deleteLogs");
	}
};

/** Admin: which fields are masked, and where each comes from (built in, code, dashboard). */
export const getMasking = async (req: Request, res: Response) => {
	try {
		res.json(await maskOverview());
	} catch (error) {
		handleError(error, res, "getMasking");
	}
};

/** Admin: save the dashboard's fields: `{ add: [...], remove: [...] }`. Applies to new logs. */
export const saveMasking = async (req: Request, res: Response) => {
	try {
		res.json(await saveMaskSettings(req.body || {}, req.user!.id));
	} catch (error) {
		if (error instanceof MaskSettingsError) return res.status(400).json({ message: error.message });
		handleError(error, res, "saveMasking");
	}
};

/** Admin: how many pre-v3 logs still hold unmasked secrets, and the progress of masking them. */
export const getMaskOldLogs = async (req: Request, res: Response) => {
	try {
		res.json(await maskOldLogsStatus());
	} catch (error) {
		handleError(error, res, "getMaskOldLogs");
	}
};

/** Admin: start masking pre-v3 logs in the background. */
export const startMaskOldLogsHandler = async (req: Request, res: Response) => {
	try {
		let extraFields: string[];
		try {
			extraFields = parseExtraFields(req.body?.extraFields);
		} catch (err) {
			return res.status(400).json({ message: (err as Error).message });
		}
		const { started } = await startMaskOldLogs(req.user!.id, { extraFields });
		if (!started) return res.status(409).json({ message: "Already running" });
		res.json(await maskOldLogsStatus());
	} catch (error) {
		handleError(error, res, "startMaskOldLogs");
	}
};

export const getSummariesInfo = async (req: Request, res: Response) => {
	try {
		const [count, oldest] = await Promise.all([
			LogSummary.estimatedDocumentCount(),
			LogSummary.findOne({}, { hour: 1 }).sort({ hour: 1 }).lean(),
		]);
		res.json({ count, oldest: oldest?.hour || null });
	} catch (error) {
		handleError(error, res, "getSummariesInfo");
	}
};

/** Admin: delete hourly summaries, all or those before `before`. */
export const deleteSummariesHandler = async (req: Request, res: Response) => {
	try {
		const before = req.body?.before ? new Date(req.body.before) : undefined;
		if (before && isNaN(before.getTime())) return res.status(400).json({ message: "Invalid date" });
		res.json({ deleted: await deleteSummaries(before) });
	} catch (error) {
		handleError(error, res, "deleteSummaries");
	}
};

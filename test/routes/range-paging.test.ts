import express from "express";
import cookieParser from "cookie-parser";
import request from "supertest";
import jwt from "jsonwebtoken";
import apiRoutes from "../../src/routes/api";
import ApiLog from "../../src/models/apilogs.model";
import { getJwtSecret } from "../../src/core/config";

const app = express();
app.use(cookieParser());
app.use("/logs/api", apiRoutes);

const session = (role: "admin" | "dev") =>
	`token=${jwt.sign({ id: "000000000000000000000001", role, purpose: "session" }, getJwtSecret(), { expiresIn: "1h" })}`;

const DAY = 24 * 60 * 60 * 1000;
const get = (url: string) => request(app).get(`/logs/api${url}`).set("Cookie", session("dev")).expect(200);

/** One log per hour going back, plus some old ones, some sharing a timestamp. */
const seed = async () => {
	const now = Date.now();
	const same = new Date(now - 10 * 60 * 1000);
	const docs = [
		...Array.from({ length: 120 }, (_, i) => ({ endpoint: `/api/recent/${i}`, date: new Date(now - i * 60 * 60 * 1000) })),
		...Array.from({ length: 5 }, (_, i) => ({ endpoint: `/api/same/${i}`, date: same })),
		...Array.from({ length: 30 }, (_, i) => ({ endpoint: `/api/old/${i}`, date: new Date(now - (200 + i) * DAY) })),
	];
	await ApiLog.insertMany(docs.map((d) => ({ method: "GET", status: d.endpoint.includes("old") ? 500 : 200, responseTime: 10, ip: "1.1.1.1", ...d })));
	return docs.length;
};

describe("date ranges and paging", () => {
	beforeEach(async () => {
		await ApiLog.deleteMany({});
	});

	it("shows every log with range=all and only recent ones with a preset", async () => {
		const total = await seed();
		expect((await get("/logs?range=all")).body.total).toBe(total);
		expect((await get("/logs?range=30d")).body.total).toBe(125);
		expect((await get("/logs?range=24h")).body.total).toBe(24 + 5);
		// A custom range wins over the preset
		const from = new Date(Date.now() - 260 * DAY).toISOString();
		const to = new Date(Date.now() - 100 * DAY).toISOString();
		expect((await get(`/logs?range=24h&from=${from}&to=${to}`)).body.total).toBe(30);
	});

	it("pages through everything with older/newer cursors, without gaps or repeats", async () => {
		const total = await seed();
		const seen: string[] = [];
		let page = (await get("/logs?range=all")).body;
		expect(page.newer).toBeNull();
		const firstIds = page.logs.map((l: any) => l._id);
		while (true) {
			seen.push(...page.logs.map((l: any) => l._id));
			if (!page.older) break;
			page = (await get(`/logs?range=all&before=${encodeURIComponent(page.older)}`)).body;
			expect(page.newer).not.toBeNull();
		}
		expect(seen).toHaveLength(total);
		expect(new Set(seen).size).toBe(total);
		const dates = await ApiLog.find({ _id: { $in: seen } }).lean();
		const byId = new Map(dates.map((d) => [String(d._id), d.date.getTime()]));
		for (let i = 1; i < seen.length; i++) expect(byId.get(seen[i])!).toBeLessThanOrEqual(byId.get(seen[i - 1])!);

		// Going back to newer from the second page returns the first page
		const second = (await get("/logs?range=all")).body;
		const back = (await get(`/logs?range=all&after=${encodeURIComponent((await get(`/logs?range=all&before=${encodeURIComponent(second.older)}`)).body.newer)}`)).body;
		expect(back.logs.map((l: any) => l._id)).toEqual(firstIds);
		expect(back.newer).toBeNull();
	});

	it("counts matches, and deletes exactly what the list shows", async () => {
		await seed();
		expect((await get("/logs/count?range=30d&status=200")).body.count).toBe(125);
		const res = await request(app)
			.post("/logs/api/logs/delete")
			.set("Cookie", session("admin"))
			.send({ range: "30d" })
			.expect(200);
		expect(res.body.deletedLogs).toBe(125);
		expect(await ApiLog.countDocuments({})).toBe(30);
	});

	it("charts a custom range with hourly or daily buckets", async () => {
		await seed();
		const short = (await get(`/status-trends?from=${new Date(Date.now() - 2 * DAY).toISOString()}`)).body;
		expect(short.hourly).toBe(true);
		expect(short.labels.length).toBeGreaterThanOrEqual(48);
		expect(short.success.reduce((a: number, b: number) => a + b, 0)).toBe(48 + 5);

		const from = new Date(Date.now() - 240 * DAY).toISOString();
		const to = new Date(Date.now() - 150 * DAY).toISOString();
		const long = (await get(`/status-trends?from=${from}&to=${to}`)).body;
		expect(long.hourly).toBe(false);
		expect(long.server.reduce((a: number, b: number) => a + b, 0)).toBe(30);
		// Average response time per day: 10 ms where there were requests, a gap elsewhere
		expect(long.avgMs.filter((v: number | null) => v !== null).every((v: number) => v === 10)).toBe(true);
		expect(long.avgMs).toContain(null);
		expect((await get(`/metrics?from=${from}&to=${to}`)).body.totalRequests).toBe(30);
		expect((await get(`/slow-endpoints?from=${from}&to=${to}`)).body.slowEndpoints.length).toBeGreaterThan(0);
		const dist = (await get(`/status-dist?from=${from}&to=${to}`)).body.distribution;
		expect(dist).toEqual([{ _id: 500, count: 30 }]);
	});
});

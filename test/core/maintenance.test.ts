import express from "express";
import cookieParser from "cookie-parser";
import request from "supertest";
import jwt from "jsonwebtoken";
import apiRoutes from "../../src/routes/api";
import ApiLog from "../../src/models/apilogs.model";
import { Task } from "../../src/models/task.model";
import { configureCore } from "../../src/core";
import { hydrateLog } from "../../src/core/blobs";
import { MASK } from "../../src/core/redact";
import { maskOldLogsStatus, startMaskOldLogs, STALLED_MS } from "../../src/core/maintenance";
import { getJwtSecret } from "../../src/core/config";

const app = express();
app.use(cookieParser());
app.use("/logs/api", apiRoutes);
const session = (role: "admin" | "dev") =>
	`token=${jwt.sign({ id: "000000000000000000000001", role, purpose: "session" }, getJwtSecret(), { expiresIn: "1h" })}`;

/** Logs the way v2 stored them: bodies and headers inline, nothing masked. */
const insertV2Logs = (n: number) =>
	ApiLog.collection.insertMany(
		Array.from({ length: n }, (_, i) => ({
			method: "POST",
			endpoint: `/api/login?token=abc${i}`,
			status: 200,
			responseTime: 5,
			ip: "1.1.1.1",
			date: new Date(),
			requestBody: { email: `u${i}@x.com`, password: "hunter2", bvn: "22222222222" },
			responseBody: { accessToken: "jwt" },
			headers: { authorization: "Bearer x" },
		}))
	);

describe("masking old logs from the dashboard", () => {
	beforeEach(() => configureCore({ redact: { add: ["bvn"] } }));
	afterAll(() => configureCore());

	it("masks every v2 log in the background with the app's redact settings, and reports progress", async () => {
		await insertV2Logs(1200);
		expect((await maskOldLogsStatus()).remaining).toBe(1200);

		const { started, run } = await startMaskOldLogs("admin-id", { pauseMs: 0 });
		expect(started).toBe(true);
		await run;

		const status = await maskOldLogsStatus();
		expect(status.remaining).toBe(0);
		expect(status.task).toMatchObject({ status: "done", done: 1200, total: 1200, running: false, startedBy: "admin-id" });

		const log = (await hydrateLog((await ApiLog.findOne({}).lean()) as any)) as any;
		expect(log.requestBody.password).toBe(MASK);
		expect(log.requestBody.bvn).toBe(MASK);
		expect(log.requestBody.email).toMatch(/@x\.com$/);
		expect(log.endpoint).not.toContain("abc");
	});

	it("runs once at a time, but a stalled run can be started again", async () => {
		await insertV2Logs(3);
		const old = new Date(Date.now() - STALLED_MS - 1000);
		await Task.create({ _id: "mask-old-logs", status: "running", startedAt: new Date(), heartbeatAt: new Date() });
		expect((await startMaskOldLogs(null)).started).toBe(false);

		await Task.updateOne({ _id: "mask-old-logs" }, { heartbeatAt: old });
		expect((await maskOldLogsStatus()).task).toMatchObject({ running: false, stalled: true });
		const again = await startMaskOldLogs(null, { pauseMs: 0 });
		expect(again.started).toBe(true);
		await again.run;
		expect((await maskOldLogsStatus()).remaining).toBe(0);
	});

	it("masks extra fields given for this run, on top of the app's settings", async () => {
		await insertV2Logs(2);
		await ApiLog.collection.updateMany({}, { $set: { "requestBody.nin": "123", "requestBody.walletPhrase": "seed words" } });
		const status = await maskOldLogsStatus();
		expect(status.settings.fields).toEqual(expect.arrayContaining(["password", "bvn"]));
		expect(status.settings.added).toEqual(["bvn"]);

		await request(app).post("/logs/api/maintenance/mask-old-logs").set("Cookie", session("admin")).send({ extraFields: "nin, $where" }).expect(400);
		const res = await request(app)
			.post("/logs/api/maintenance/mask-old-logs")
			.set("Cookie", session("admin"))
			.send({ extraFields: "nin, walletPhrase" })
			.expect(200);
		expect(res.body.task.extraFields).toEqual(["nin", "walletPhrase"]);
		for (let i = 0; i < 100 && (await maskOldLogsStatus()).task!.running; i++) await new Promise((r) => setTimeout(r, 50));

		const log = (await hydrateLog((await ApiLog.findOne({}).lean()) as any)) as any;
		expect(log.requestBody).toMatchObject({ password: MASK, bvn: MASK, nin: MASK, walletPhrase: MASK });
	});

	it("is for admins only", async () => {
		await request(app).get("/logs/api/maintenance/mask-old-logs").set("Cookie", session("dev")).expect(403);
		await request(app).post("/logs/api/maintenance/mask-old-logs").set("Cookie", session("dev")).expect(403);
		const res = await request(app).get("/logs/api/maintenance/mask-old-logs").set("Cookie", session("admin")).expect(200);
		expect(res.body).toMatchObject({ remaining: 0, task: null });
	});
});

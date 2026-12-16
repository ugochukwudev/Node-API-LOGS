import express from "express";
import cookieParser from "cookie-parser";
import request from "supertest";
import jwt from "jsonwebtoken";
import apiRoutes from "../../src/routes/api";
import ApiLog from "../../src/models/apilogs.model";
import { configureCore, getWriter, setDashboardRedact } from "../../src/core";
import { hydrateLog } from "../../src/core/blobs";
import { MASK } from "../../src/core/redact";
import { loadMaskSettings } from "../../src/core/masking";
import { getJwtSecret } from "../../src/core/config";

const app = express();
app.use(cookieParser());
app.use("/logs/api", apiRoutes);
const session = (role: "admin" | "dev") =>
	`token=${jwt.sign({ id: "000000000000000000000001", role, purpose: "session" }, getJwtSecret(), { expiresIn: "1h" })}`;
const save = (body: Record<string, unknown>, role: "admin" | "dev" = "admin") =>
	request(app).put("/logs/api/masking").set("Cookie", session(role)).send(body);

/** Log one request through the app's real writer and read it back. */
const logBody = async (requestBody: Record<string, unknown>, headers: Record<string, string> = {}) => {
	await ApiLog.deleteMany({});
	getWriter().enqueue({
		method: "POST", endpoint: "/api/login", status: 200, responseTime: 5, requestBody, responseBody: {},
		headers, ip: "1.1.1.1", date: new Date(), sessionLogs: [],
	});
	await getWriter().flush();
	return (await hydrateLog((await ApiLog.findOne({}).lean()) as any)) as any;
};

describe("masked fields managed in the dashboard", () => {
	afterEach(() => {
		configureCore();
		setDashboardRedact({});
	});

	it("adds fields and switches built-in ones off for new logs", async () => {
		const res = await save({ add: ["passcode", "walletPhrase"], remove: ["pin"] }).expect(200);
		expect(res.body.masked.fields).toEqual(expect.arrayContaining(["password", "passcode", "walletPhrase"]));
		expect(res.body.masked.fields).not.toContain("pin");

		const log = await logBody({ email: "a@x.com", password: "p", passcode: "1234", wallet_phrase: "seed", pin: "0000" });
		expect(log.requestBody).toEqual({ email: "a@x.com", password: MASK, passcode: MASK, wallet_phrase: MASK, pin: "0000" });
	});

	it("can stop masking a built-in header too", async () => {
		await save({ remove: ["x-api-key"] }).expect(200);
		const log = await logBody({}, { authorization: "Bearer x", "x-api-key": "k" });
		expect(log.headers).toMatchObject({ authorization: MASK, "x-api-key": "k" });
	});

	it("keeps code settings in charge and explains what can't be changed", async () => {
		configureCore({ redact: { add: ["bvn"] } });
		expect((await save({ remove: ["bvn"] }).expect(400)).body.message).toMatch(/redact option in your code/);
		expect((await save({ remove: ["nin"] }).expect(400)).body.message).toMatch(/isn't masked/);
		expect((await save({ add: ["bad name"] }).expect(400)).body.message).toMatch(/isn't a field name/);

		// Built-in and code fields aren't stored twice; account_number and accountNumber are one field.
		const res = await save({ add: ["password", "bvn", "accountNumber", "account_number"] }).expect(200);
		expect(res.body.dashboard.add).toEqual(["accountNumber"]);
		expect(res.body.code.add).toEqual(["bvn"]);
	});

	it("other servers pick the change up from the database", async () => {
		await save({ add: ["nin"] }).expect(200);
		setDashboardRedact({}); // another server that hasn't refreshed yet
		expect((await logBody({ nin: "1" })).requestBody.nin).toBe("1");
		await loadMaskSettings();
		expect((await logBody({ nin: "1" })).requestBody.nin).toBe(MASK);
	});

	it("can switch off one field caught by a word", async () => {
		await save({ remove: ["tokenType"] }).expect(200);
		const log = await logBody({ tokenType: "Bearer", accessToken: "x" });
		expect(log.requestBody).toEqual({ tokenType: "Bearer", accessToken: MASK });
	});

	it("is for admins only", async () => {
		await request(app).get("/logs/api/masking").set("Cookie", session("dev")).expect(403);
		await save({ add: ["x"] }, "dev").expect(403);
		const res = await request(app).get("/logs/api/masking").set("Cookie", session("admin")).expect(200);
		expect(res.body.builtInFields).toContain("password");
	});
});

import express from "express";
import cookieParser from "cookie-parser";
import request from "supertest";
import jwt from "jsonwebtoken";
import authRoutes from "../../src/routes/auth";
import apiRoutes from "../../src/routes/api";
import { Access, AuthLimit } from "../../src/models/access.model";
import { createInvite } from "../../src/core/accounts";
import { getJwtSecret, setAdmins, setExporters } from "../../src/core/config";
import { currentStep, totpAt } from "../../src/core/totp";
import { IP_MAX_FAILURES } from "../../src/core/access";
import { createIpAllowlist } from "../../src/core/client-ip";
import { createDashboard } from "../../src/dashboard/server";
import { writeLogs } from "../helpers/write-logs";

const OWNER = "owner@company.com";
const ADMIN2 = "ops@company.com";

const makeApp = (trustProxy = false) => {
	const app = express();
	if (trustProxy) app.set("trust proxy", 1);
	app.use(cookieParser());
	app.use("/logs/api", apiRoutes);
	app.use("/logs/auth", authRoutes);
	return app;
};

const session = (email: string, role: "admin" | "dev" = "admin") =>
	`token=${jwt.sign({ id: "000000000000000000000001", role, email, purpose: "session" }, getJwtSecret(), { expiresIn: "1h" })}`;

/** Entries are written in the background; wait for them. */
const entries = async (filter: Record<string, unknown> = {}, count = 1) => {
	for (let i = 0; i < 50; i++) {
		const rows = await Access.find(filter).sort({ _id: 1 }).lean();
		if (rows.length >= count) return rows;
		await new Promise(r => setTimeout(r, 20));
	}
	return Access.find(filter).sort({ _id: 1 }).lean();
};

describe("dashboard access log and limits", () => {
	beforeEach(() => {
		setAdmins([OWNER, ADMIN2]);
		setExporters(undefined);
	});

	it("only the first admin can export by default, and every try is recorded", async () => {
		await writeLogs([{ endpoint: "/api/x", status: 200 }]);
		const app = makeApp(true);
		await request(app).get("/logs/api/export?format=jsonl").set("Cookie", session(OWNER)).set("X-Forwarded-For", "198.51.100.9").expect(200);
		const denied = await request(app).get("/logs/api/export?format=jsonl").set("Cookie", session(ADMIN2)).expect(403);
		expect(denied.body.message).toMatch(/Only the account owner/);
		await request(app).get("/logs/api/export?format=csv").set("Cookie", session("dev@company.com", "dev")).expect(403);
		await request(app).get("/logs/api/export/formats").set("Cookie", session(ADMIN2)).expect(403);

		const rows = await entries({ action: "export" }, 3);
		expect(rows.map(r => [r.email, r.ok, r.status])).toEqual([
			[OWNER, true, 200], [ADMIN2, false, 403], ["dev@company.com", false, 403],
		]);
		expect(rows[0].ip).toBe("198.51.100.9");
		expect(rows[0].forwardedFor).toBe("198.51.100.9");
		expect(rows[0].details).toMatchObject({ format: "jsonl" });
	});

	it("the exporters option widens who can export", async () => {
		setExporters([ADMIN2]);
		await writeLogs([{ endpoint: "/api/x", status: 200 }]);
		await request(makeApp()).get("/logs/api/export?format=jsonl").set("Cookie", session(ADMIN2)).expect(200);
		await request(makeApp()).get("/logs/api/export?format=jsonl").set("Cookie", session(OWNER)).expect(403);
	});

	it("records views, searches and sign-ins; only admins can read it", async () => {
		const app = makeApp();
		await request(app).get("/logs/api/logs?endpoint=kyc").set("Cookie", session(ADMIN2)).expect(200);
		await request(app).get("/logs/api/logs/0123456789abcdef01234567").set("Cookie", session(ADMIN2)).expect(404);

		const invite = await createInvite("dev@company.com");
		const agent = request.agent(app);
		await agent.post(`/logs/auth/invites/${invite.path.split("/").pop()}/accept`).send({ password: "correct-horse" }).expect(200);
		const setup = await agent.get("/logs/auth/2fa/setup").expect(200);
		await agent.post("/logs/auth/2fa/enable").send({ code: totpAt(setup.body.secret, currentStep()) }).expect(200);
		await agent.post("/logs/auth/logout").expect(200);
		await request(app).post("/logs/auth/login").send({ email: "dev@company.com", password: "wrong-password" }).expect(400);

		await entries({}, 7);
		await request(app).get("/logs/api/access").set("Cookie", session("dev@company.com", "dev")).expect(403);
		const res = await request(app).get("/logs/api/access").set("Cookie", session(OWNER)).expect(200);
		const seen = res.body.entries.map((e: any) => `${e.action}:${e.email}:${e.ok}`).reverse();
		expect(seen).toEqual(expect.arrayContaining([
			`view-requests:${ADMIN2}:true`,
			`view-request:${ADMIN2}:false`,
			"setup-link-used:dev@company.com:true",
			"sign-in:dev@company.com:true",
			"sign-out:dev@company.com:true",
			"sign-in-failed:dev@company.com:false",
		]));
		const search = res.body.entries.find((e: any) => e.action === "view-requests");
		expect(search.details).toEqual({ endpoint: "kyc" });

		const failed = await request(app).get("/logs/api/access?failed=1").set("Cookie", session(OWNER)).expect(200);
		expect(failed.body.entries.every((e: any) => e.ok === false)).toBe(true);
		// There is no way to delete it from the dashboard
		await request(app).delete("/logs/api/access").set("Cookie", session(OWNER)).expect(404);
	});

	it("limits failed sign-in steps per IP, across accounts", async () => {
		const app = makeApp(true);
		const from = (ip: string, email: string) =>
			request(app).post("/logs/auth/login").set("X-Forwarded-For", ip).send({ email, password: "nope-nope" });
		for (let i = 0; i < IP_MAX_FAILURES; i++) await from("203.0.113.5", `user${i}@company.com`).expect(400);
		const blocked = await from("203.0.113.5", "someone@company.com").expect(429);
		expect(blocked.body.message).toMatch(/from your network/);
		// Another address isn't affected
		await from("203.0.113.6", "someone@company.com").expect(400);
		expect(await AuthLimit.countDocuments()).toBe(2);
		await entries({ action: "sign-in-blocked" });
	});

	it("an IP allowlist hides the dashboard from everyone else", async () => {
		expect(() => createIpAllowlist(["not-an-ip"])).toThrow(/isn't an IP address/);
		expect(() => createIpAllowlist(["10.0.0.0/40"])).toThrow();
		expect(createIpAllowlist([])).toBeNull();
		const allow = createIpAllowlist(["203.0.113.7", "10.0.0.0/8", "2001:db8::/32"])!;
		expect(["203.0.113.7", "10.4.5.6", "2001:db8::1"].map(allow)).toEqual([true, true, true]);
		expect(["203.0.113.8", "11.0.0.1", "unknown"].map(allow)).toEqual([false, false, false]);

		const host = express();
		host.set("trust proxy", 1);
		host.use(createDashboard("/logs", { allowIp: allow }));
		await request(host).get("/logs/login").set("X-Forwarded-For", "8.8.8.8").expect(404);
		await request(host).post("/logs/auth/login").set("X-Forwarded-For", "8.8.8.8").send({}).expect(404);
		const ok = await request(host).get("/logs/auth/me").set("X-Forwarded-For", "10.1.1.1");
		expect(ok.status).toBe(401);
	});
});

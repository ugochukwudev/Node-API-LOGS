import ApiLog from "../../src/models/apilogs.model";
import { configureCore, getWriter } from "../../src/core";
import { hydrateLog } from "../../src/core/blobs";
import { MASK } from "../../src/core/redact";
import { createBodyPolicy, keepBody, NOT_KEPT } from "../../src/core/bodies";

const logOne = async (endpoint: string, requestBody: unknown, responseBody: unknown, sessionLogs: string[] = []) => {
	await ApiLog.deleteMany({});
	getWriter().enqueue({
		method: "POST", endpoint, status: 200, responseTime: 5, requestBody, responseBody,
		headers: {}, ip: "1.1.1.1", date: new Date(), sessionLogs,
	});
	await getWriter().flush();
	return (await hydrateLog((await ApiLog.findOne({}).lean()) as any)) as any;
};

describe("per-route body rules", () => {
	afterEach(() => configureCore());

	it("keeps nothing, or only the listed fields", () => {
		expect(keepBody("none", { bvn: "1" })).toBe(NOT_KEPT);
		expect(keepBody("all", { bvn: "1" })).toEqual({ bvn: "1" });
		expect(keepBody(undefined, { bvn: "1" })).toEqual({ bvn: "1" });
		expect(keepBody(["status", "data.reference", "data.missing"], { status: "ok", message: "hi", data: { reference: "R1", account: "0123" } }))
			.toEqual({ status: "ok", data: { reference: "R1" } });
		expect(keepBody(["id"], [{ id: 1, nin: "x" }, { id: 2, nin: "y" }])).toEqual([{ id: 1 }, { id: 2 }]);
		expect(keepBody(["id"], "plain text")).toBe(NOT_KEPT);
	});

	it("leaves empty bodies alone, so 'not sent' still shows", () => {
		expect(keepBody("none", {})).toEqual({});
		expect(keepBody("none", undefined)).toBeUndefined();
	});

	it("uses the first rule whose routes match, ignoring the query string", () => {
		const rule = createBodyPolicy([
			{ routes: ["/api/kyc*"], request: "none" },
			{ routes: [/^\/api\//], response: ["status"] },
		]);
		expect(rule("/api/kyc/verify?x=1")?.request).toBe("none");
		expect(rule("/api/users")?.response).toEqual(["status"]);
		expect(rule("/health")).toBeUndefined();
	});

	it("refuses malformed rules at startup", () => {
		expect(() => createBodyPolicy([{ routes: [] }])).toThrow(/at least one route/);
		expect(() => createBodyPolicy([{ routes: ["/a"], request: "some" as any }])).toThrow(/'all', 'none'/);
	});

	it("applies to saved logs, then masks what is kept", async () => {
		configureCore({ bodies: [
			{ routes: ["/api/kyc/*"], request: "none", response: "none" },
			{ routes: ["/api/transfer"], request: ["amount", "transactionPin"], response: ["status"] },
		] });
		const kyc = await logOne("/api/kyc/submit", { bvn: "222", nin: "333" }, { address: "x" });
		expect(kyc.requestBody).toBe(NOT_KEPT);
		expect(kyc.responseBody).toBe(NOT_KEPT);

		const transfer = await logOne("/api/transfer", { amount: 50, transactionPin: "1234", account: "0123" }, { status: "ok", balance: 9 });
		expect(transfer.requestBody).toEqual({ amount: 50, transactionPin: MASK });
		expect(transfer.responseBody).toEqual({ status: "ok" });

		const other = await logOne("/api/other", { a: 1 }, { b: 2 });
		expect(other.requestBody).toEqual({ a: 1 });
	});

	it("masks secrets in console output", async () => {
		const log = await logOne("/api/x", {}, {}, ["[STDOUT] user login password=hunter2", "[STDOUT] plain"]);
		expect(log.sessionLogs).toEqual([`[STDOUT] user login password=${MASK}`, "[STDOUT] plain"]);
	});
});

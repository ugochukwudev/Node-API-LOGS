import ApiLog from "../../src/models/apilogs.model";
import { LogWriter } from "../../src/core/writer";
import { createRedactor, MASK } from "../../src/core/redact";
import { hydrateLog } from "../../src/core/blobs";
import { limitKey } from "../../src/core/access";
import { MAX_LINE_CHARS, runWithCapture } from "../../src/core/capture";

const entry = (over: Record<string, unknown> = {}) => ({
	method: "POST", endpoint: "/api/x", status: 200, responseTime: 1, requestBody: {}, responseBody: {},
	headers: {}, ip: "1.1.1.1", date: new Date(), sessionLogs: [] as string[], ...over,
});

describe("memory and size limits", () => {
	it("cuts a huge request body instead of failing to save the log", async () => {
		const writer = new LogWriter({ redactor: createRedactor(), isConnected: () => true, maxBodyBytes: 1000 });
		writer.enqueue(entry({ requestBody: { password: "p", blob: "x".repeat(50_000) } }));
		await writer.flush();
		writer.stop();
		const log = (await hydrateLog((await ApiLog.findOne({}).lean()) as any)) as any;
		expect(typeof log.requestBody).toBe("string");
		expect(log.requestBody).toContain("[TRUNCATED] request body over 1000 bytes");
		expect(log.requestBody).toContain(`"password":"${MASK}"`);
		expect(log.requestBody.length).toBeLessThan(1100);
	});

	it("drops new logs once the buffer holds too many bytes", async () => {
		const writer = new LogWriter({ redactor: createRedactor(), isConnected: () => true, maxBufferBytes: 10_000, flushIntervalMs: 60_000 });
		for (let i = 0; i < 5; i++) writer.enqueue(entry({ endpoint: `/api/big/${i}`, approxBytes: 4_000 }));
		await writer.flush();
		writer.stop();
		expect(await ApiLog.countDocuments({})).toBe(2);
	});

	it("caps each console line", async () => {
		const store = await new Promise<any>((resolve) =>
			runWithCapture((s) => {
				process.stdout.write("y".repeat(MAX_LINE_CHARS * 3) + "\n");
				resolve(s);
			})
		);
		expect(store.sessionLogs[0].length).toBeLessThan(MAX_LINE_CHARS + 100);
		expect(store.sessionLogs[0]).toContain("[TRUNCATED] line over");
	});

	it("masks a quoted secret cut off by the line cap", () => {
		expect(createRedactor().text('{"password":"abcdef')).toBe(`{"password":"${MASK}`);
	});

	it("counts IPv6 addresses by their /64", () => {
		expect(limitKey("203.0.113.5")).toBe("ip:203.0.113.5");
		expect(limitKey("2001:db8:1:2:aaaa::1")).toBe(limitKey("2001:db8:1:2:bbbb:cccc:dddd:eeee"));
		expect(limitKey("2001:db8::1")).toBe("ip6:2001:db8:0:0::/64");
		expect(limitKey("2001:db8:1:2::1")).not.toBe(limitKey("2001:db8:1:3::1"));
	});
});

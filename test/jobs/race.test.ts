import JobLog from "../../src/models/joblog.model";
import { recordEnqueued, runTracked } from "../../src/core/jobs";

describe("job records under a fast worker", () => {
	it("one record per job when the worker starts while the job is still being recorded as queued", async () => {
		await JobLog.createIndexes();
		for (let i = 0; i < 30; i++) {
			const ref = { library: "bull", queue: "emails", name: "send", jobId: `race-${i}` };
			await Promise.all([
				recordEnqueued(ref, { to: "a@x.com" }),
				runTracked({ ...ref, payload: { to: "a@x.com" }, attempt: 1 }, async () => "sent"),
			]);
		}
		const counts = await JobLog.aggregate([{ $group: { _id: "$jobId", n: { $sum: 1 } } }, { $match: { n: { $gt: 1 } } }]);
		expect(counts).toEqual([]);
		expect(await JobLog.countDocuments({ status: "completed" })).toBe(30);
	});

	it("a repeating job gets a new record for each run", async () => {
		await JobLog.createIndexes();
		const ref = { library: "agenda", queue: "agenda", name: "nightly", jobId: "repeat-1" };
		await runTracked({ ...ref, payload: {} }, async () => "ok");
		await runTracked({ ...ref, payload: {} }, async () => "ok");
		expect(await JobLog.countDocuments({ jobId: "repeat-1", status: "completed" })).toBe(2);
	});
});

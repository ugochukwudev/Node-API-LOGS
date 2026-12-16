import { createRedactor, MASK } from "../../src/core/redact";

describe("createRedactor", () => {
	const r = createRedactor();

	it("masks passwords but keeps emails", () => {
		expect(r.body({ email: "ada@company.com", password: "hunter2" })).toEqual({
			email: "ada@company.com",
			password: MASK,
		});
	});

	it("leaves empty and null values as they were", () => {
		expect(r.body({ password: "", otp: null, pin: undefined })).toEqual({
			password: "",
			otp: null,
			pin: undefined,
		});
	});

	it("uses a fixed-length mask that does not reveal the secret's length", () => {
		const short = r.body({ password: "a" }) as any;
		const long = r.body({ password: "a".repeat(40) }) as any;
		expect(short.password).toBe(long.password);
	});

	it("matches regardless of case, snake_case or kebab-case", () => {
		expect(
			r.body({ Access_Token: "x", "refresh-token": "y", APIKEY: "z", cardNumber: "4111" })
		).toEqual({ Access_Token: MASK, "refresh-token": MASK, APIKEY: MASK, cardNumber: MASK });
	});

	it("masks nested fields and fields inside arrays", () => {
		expect(
			r.body({
				user: { credentials: { password: "p" } },
				cards: [{ cvv: "123", last4: "4242" }],
			})
		).toEqual({
			user: { credentials: { password: MASK } },
			cards: [{ cvv: MASK, last4: "4242" }],
		});
	});

	it("masks a sensitive field whose value is an object", () => {
		expect(r.body({ token: { value: "abc" } })).toEqual({ token: MASK });
	});

	it("passes through non-object bodies", () => {
		expect(r.body("plain text")).toBe("plain text");
		expect(r.body(42)).toBe(42);
	});

	it("does not mutate the original object", () => {
		const input = { password: "p" };
		r.body(input);
		expect(input.password).toBe("p");
	});

	it("supports adding and removing fields", () => {
		const custom = createRedactor({ add: ["bvn"], remove: ["pin"] });
		expect(custom.body({ bvn: "222", pin: "1234", password: "p" })).toEqual({
			bvn: MASK,
			pin: "1234",
			password: MASK,
		});
	});

	it("masks sensitive headers", () => {
		expect(
			r.headers({
				Authorization: "Bearer abc",
				cookie: "sid=1",
				"set-cookie": ["a=1", "b=2"],
				"x-api-key": "k",
				"content-type": "application/json",
			})
		).toEqual({
			Authorization: MASK,
			cookie: MASK,
			"set-cookie": MASK,
			"x-api-key": MASK,
			"content-type": "application/json",
		});
	});

	it("masks sensitive query string parameters and keeps the rest untouched", () => {
		expect(r.url("/reset?token=abc123&email=ada%40x.com&page=2")).toBe(
			`/reset?token=${MASK}&email=ada%40x.com&page=2`
		);
		expect(r.url("/reset?token=&x=1")).toBe("/reset?token=&x=1");
		expect(r.url("/plain")).toBe("/plain");
	});

	it("matches whole words inside a field name", () => {
		expect(
			r.body({
				newPassword: "a", confirm_password: "b", transactionPin: "1234", newPin: "9999",
				totp: "123456", fcmToken: "t", clientSecret: "s", pins: ["1", "2"], passcode: "p",
			})
		).toEqual({
			newPassword: MASK, confirm_password: MASK, transactionPin: MASK, newPin: MASK,
			totp: MASK, fcmToken: MASK, clientSecret: MASK, pins: MASK, passcode: MASK,
		});
	});

	it("does not mask words that merely contain a secret word", () => {
		const input = { shipping: "DHL", spinner: 1, pinned: "yes", passport: "A1", bypassed: "no", topic: "x", tokenizer: "bpe" };
		expect(r.body(input)).toEqual(input);
	});

	it("keeps yes/no values", () => {
		expect(r.body({ hasPin: true, otpVerified: false })).toEqual({ hasPin: true, otpVerified: false });
	});

	it("masks a dotted path exactly, and words added by name", () => {
		const custom = createRedactor({ add: ["deviceInfo.uniqueId", "qrcode", "signedUrl"] });
		expect(
			custom.body({
				deviceInfo: { uniqueId: "dev-1", model: "Pixel" },
				other: { uniqueId: "keep" },
				data: { QRCode: "data:image/png", signedURL: "https://s3/x?sig=1" },
			})
		).toEqual({
			deviceInfo: { uniqueId: MASK, model: "Pixel" },
			other: { uniqueId: "keep" },
			data: { QRCode: MASK, signedURL: MASK },
		});
	});

	it("removing one exact field keeps the rest of its word masked", () => {
		const custom = createRedactor({ remove: ["tokenType"] });
		expect(custom.body({ tokenType: "Bearer", accessToken: "x" })).toEqual({ tokenType: "Bearer", accessToken: MASK });
	});

	it("masks secrets in console text", () => {
		expect(r.text("login password=hunter2 user=ada")).toBe(`login password=${MASK} user=ada`);
		expect(r.text(`{"newPassword":"x","email":"a@b.c"}`)).toBe(`{"newPassword":"${MASK}","email":"a@b.c"}`);
		expect(r.text("{ transactionPin: '1234', amount: 50 }")).toBe(`{ transactionPin: '${MASK}', amount: 50 }`);
		expect(r.text("GET /reset?token=abc&page=2")).toBe(`GET /reset?token=${MASK}&page=2`);
		expect(r.text("connect mongodb+srv://app:S3cret@cluster0.x.net/db")).toBe(`connect mongodb+srv://app:${MASK}@cluster0.x.net/db`);
		expect(r.text("auth Bearer abcdefghijklmnop")).toBe(`auth Bearer ${MASK}`);
		expect(r.text("jwt eyJhbGciOi.eyJzdWIiOjF9.sig_part")).toBe(`jwt ${MASK}`);
		expect(r.text("hasPin: true, shipping=DHL")).toBe("hasPin: true, shipping=DHL");
	});
});

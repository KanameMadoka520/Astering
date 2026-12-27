/** Real-time browser recordings. Only tools/rewrite/favorites_browser.py sets the isolated fixture. */
import { chromium, expect as baseExpect } from "@playwright/test";
import assert from "node:assert/strict";
const {
	LAB_ORIGIN: base,
	LAB_LOGIN,
	WALK_OUTPUT: folder,
	ASTERING_LAB_DIR,
} = process.env;
assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(base));
assert.ok(
	LAB_LOGIN &&
		ASTERING_LAB_DIR &&
		folder.startsWith(ASTERING_LAB_DIR + "/walkthrough/"),
);
const expect = baseExpect.configure({ timeout: 9500 });
const browser = await chromium.launch({
	executablePath: process.env.BROWSER_PATH,
});

async function record(width, height) {
	const viewport = { width, height };
	const compact = width < 600;
	const context = await browser.newContext({
		locale: "zh-CN",
		timezoneId: "Asia/Shanghai",
		viewport,
		hasTouch: compact,
		isMobile: compact,
	});
	const errors = [];
	const login = await context.request.post(base + "/api/v2/login", {
		data: { username: "mapper", password: LAB_LOGIN },
	});
	assert.equal(login.status(), 200);
	const page = await context.newPage();
	page.setDefaultTimeout(10500);
	page.on("pageerror", (e) => errors.push(e.name));
	page.on("request", (req) => {
		const url = new URL(req.url());
		if (url.origin !== base && !["data:", "blob:"].includes(url.protocol))
			errors.push("external");
	});
	const sample = async (label) => {
		await page.evaluate(() => document.fonts.ready);
		await page.waitForTimeout(300);
		await page.screenshot({
			path: folder + "/" + width + "-" + label + ".png",
		});
		assert.ok(
			await page.evaluate(
				() => document.documentElement.scrollWidth <= innerWidth,
			),
			label,
		);
		console.log(width, label);
	};
	try {
		for (const [view, kind] of [
			[-2, "gantt"],
			[-3, "table"],
			[-1, "list"],
		]) {
			await page.goto(base + "/projects/-1/" + view);
			await page.locator(".views[data-view=" + kind + "]").waitFor();
			if (kind !== "gantt")
				await page.getByText("北极日记", { exact: true }).first().waitFor();
			await sample(kind);
		}
		const open = page
			.locator(".views .name")
			.filter({ hasText: "北极日记" })
			.first();
		if (compact) await open.tap();
		else await open.click();
		const star = page
			.locator(
				'button[aria-label="收藏任务"],button[aria-label="Favorite task"]',
			)
			.first();
		await expect(star).toHaveAttribute("aria-pressed", "true");
		await sample("drawer");
		const [result] = await Promise.all([
			page.waitForResponse(
				(r) =>
					r.request().method() === "PATCH" && /\/tasks\/\d+$/.test(r.url()),
			),
			compact ? star.tap() : star.click(),
		]);
		assert.equal(result.status(), 200);
		await expect(star).toHaveAttribute("aria-pressed", "false");
		await page.keyboard.press("Escape");
		await expect(star).toHaveCount(0);
		await expect(open).toHaveCount(0);
		await page.reload();
		await page.locator(".views[data-view=list]").waitFor();
		await sample("empty");
		await expect(open).toHaveCount(0);
		assert.deepEqual(errors, []);
	} catch (e) {
		await sample("failure");
		throw e;
	} finally {
		await context.close();
	}
}
const width = Number(process.env.WIDTH);
try {
	await record(width, width === 1366 ? 768 : width === 390 ? 844 : 640);
} finally {
	await browser.close();
}

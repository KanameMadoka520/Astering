import { chromium, webkit, firefox, expect as base } from "@playwright/test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";

import {
	accountActions,
	ownership,
	switchFragment,
} from "../tools/rewrite/admin-ux/actions.mjs";
const { home, owners, pairs, engine, out } = JSON.parse(
	readFileSync(0, "utf8"),
);
assert.match(home, /^http:\/\/127\.0\.0\.1:\d+$/);
const browser = await { chromium, webkit, firefox }[engine].launch({
	executablePath: process.env.BROWSER_PATH,
});
const expect = base.configure({ timeout: 12_000 });
const button = (at, name) => at.getByRole("button", { name, exact: true });
const failures = [];
let step = "initial";
async function tab(width, locale) {
	const context = await browser.newContext({
		locale,
		viewport: { width, height: width === 320 ? 690 : 890 },
		hasTouch: width < 500,
		serviceWorkers: "block",
	});
	const page = await context.newPage();
	page.setDefaultTimeout(13_000);
	page.on("pageerror", (e) => {
		const stamp =
			String(e.stack).match(/\/assets\/[\w.-]+\.js:\d+(?::\d+)?/)?.[0] ?? "";
		const kind =
			/^(?:TypeError|RangeError|AbortError|ReferenceError|SyntaxError|Error)$/.test(
				e.name,
			)
				? e.name
				: "other";
		const detail = /dynamically imported|module script/i.test(e.message)
			? "module"
			: /network|load fail|fetch/i.test(e.message)
				? "connection"
				: /abort|cancel/i.test(e.message)
					? "canceled"
					: "other";
		failures.push([step, "page exception", kind, stamp, detail]);
	});
	page.on("requestfailed", (r) => {
		if (["style", "stylesheet", "script"].includes(r.resourceType())) {
			console.error(
				"public resource interrupted",
				step,
				r.resourceType(),
				r.failure()?.errorText?.match(/net::ERR_[A-Z_]+/)?.[0] ?? "",
			);
		}
	});
	await context.route("**/*", (r) => {
		if (new URL(r.request().url()).origin === home) return r.continue();
		failures.push("external request");
		return r.abort();
	});
	await page.routeWebSocket(/.*/, (s) => {
		if (new URL(s.url()).origin === home.replace(/^http:/, "ws:"))
			s.connectToServer();
		else {
			failures.push("external socket");
			void s.close();
		}
	});
	return page;
}
async function shot(page, name, width) {
	const layout = await page.evaluate(() => {
		const root =
			document.querySelector("dialog[open]") ??
			document.querySelector(".mg-console") ??
			document.documentElement;
		return [
			document.documentElement.scrollWidth - window.innerWidth,
			root.scrollWidth - root.clientWidth,
			...Array.from(
				root.querySelectorAll(".mg-line,.mg-actions,.module-list li"),
			).map((n) => n.scrollWidth - n.clientWidth),
		];
	});
	assert.ok(
		Math.max(...layout) <= 1,
		"overflow in " + name + " " + width + " " + Math.max(...layout),
	);
	await page.screenshot({
		path: out + "/" + width + "-" + name + ".png",
		animations: "disabled",
	});
}
async function run(width, owner) {
	const zh = owner.language === "zh-CN";
	const t = (a, b) => (zh ? a : b);
	const p = await tab(width, owner.language);
	const guest = await tab(width, owner.language);
	const menu = p.locator(".mg-top nav");
	const follow = async (href) => menu.locator('a[href="' + href + '"]').click();
	const marker = "Studio " + width;
	const phase = (name) => {
		step = name;
	};
	const actions = {
		p,
		width,
		t,
		pair: pairs[width],
		expect,
		button,
		phase,
		shot,
	};
	try {
		step = "login";
		await p.goto(home + "/admin");
		await p
			.locator("input[autocomplete=username]:visible")
			.fill(owner.username);
		await p.locator("#password").fill(owner.password);
		await p.locator("button[type=submit]").click();
		await p
			.locator("input[autocomplete=username]")
			.waitFor({ state: "hidden" });
		if (!p.url().includes("/admin")) await p.goto(home + "/admin");
		step = "overview";
		await expect(p.locator(".module-list li")).toHaveCount(4);
		await expect(p.locator(".module-list .enabled")).toHaveCount(3);
		await shot(p, "overview", width);
		step = "protected user";
		await follow("/admin/users");
		const query = p.locator(".mg-console input[type=search]");
		await query.fill("observatory");
		await query.press("Enter");
		const protectedUser = p
			.locator(".mg-items article")
			.filter({ hasText: "observatory" });
		await expect(protectedUser).toContainText(
			t("受保护", "Protected operator"),
		);
		await expect(button(protectedUser, t("管理", "Manage"))).toHaveCount(0);
		await shot(p, "protected", width);
		await accountActions(actions);
		step = "project ownership";
		await follow("/admin/projects");
		await expect(p.locator(".mg-items article").first()).toBeVisible();
		await shot(p, "projects", width);
		step = "project filters";
		const firstProject = p.locator(".mg-items article").first();
		await expect(firstProject).toBeInViewport({ ratio: 0.68 });
		const more = p.locator(".project-form .advanced");
		const panel = p.locator("#owner-filters");
		if (width < 500) {
			await expect(more).toHaveAttribute("aria-expanded", "false");
			await expect(panel).toBeHidden();
			await more.click();
			await expect(more).toHaveAttribute("aria-expanded", "true");
		}
		await expect(panel).toBeVisible();
		const ownerId = panel.locator("input[name=project-owner]");
		await ownerId.fill("0");
		await ownerId.press("Enter");
		await expect(p.locator(".mg-stack .mg-error")).toContainText(
			t("有效的所有者", "positive owner"),
		);
		await expect(panel).toBeVisible();
		await ownerId.fill("");
		await panel.getByRole("checkbox").check();
		await shot(p, "filters", width);
		await p
			.locator(
				width < 500
					? ".project-form .compact-submit"
					: ".mg-search-row button[type=submit]",
			)
			.click();
		if (width < 500) await expect(panel).toBeHidden();
		await expect(p.locator(".project-form .mg-tag")).toContainText(
			t("已排除默认项目", "Default projects excluded"),
		);
		await expect(firstProject).toBeVisible();
		await expect(p.locator(".mg-items")).not.toContainText(
			t("请先让所有者", "Ask the owner"),
		);
		await button(p, t("重置筛选", "Reset filters")).click();
		await expect(p.locator(".project-form .mg-tag")).toHaveCount(0);
		await expect(p.locator(".mg-items")).toContainText(
			t("请先让所有者", "Ask the owner"),
		);

		await ownership(actions);
		step = "administration invitation";
		await follow("/admin/invite-links");
		await button(p, t("新建邀请", "Create invitation")).click();
		const modal = p.locator("dialog[open]");
		await modal.getByLabel(t("邀请名称", "Invitation name")).fill(marker);
		await modal
			.getByRole("button", { name: /注册后加入团队|Join teams on signup/ })
			.click();
		await modal.getByLabel(/Polaris studio/).check();
		await modal.locator("input[name=confirm]").check();
		await shot(p, "link-form", width);
		step = "create";
		await button(modal, t("创建链接", "Create link")).click();
		const link = await modal.locator("textarea").inputValue();
		assert.ok(link.startsWith(home + "/register#invite-link="));
		await button(modal, t("已保存，关闭", "I saved it, close")).click();
		const row = p.locator(".mg-items article").filter({ hasText: marker });
		await expect(row).toHaveCount(1);
		await shot(p, "links", width);
		step = "visitor";
		await switchFragment(guest, home, link, expect, phase);
		const username = "enrolled" + width;
		await guest.locator("input[autocomplete=username]").fill(username);
		await guest.locator("input[type=email]").fill(username + "@example.test");
		const pwd = randomBytes(16).toString("hex");
		const boxes = guest.locator("input[autocomplete=new-password]");
		for (const field of await boxes.all()) await field.fill(pwd);
		const registration = guest.waitForResponse(
			(r) =>
				r.url().endsWith("/api/v2/register") && r.request().method() === "POST",
		);
		await guest.locator("button[type=submit]").click();
		assert.equal((await registration).status(), 201);
		await expect(guest.getByText(/账号已创建|Account created/)).toBeVisible();
		step = "revoke";
		const search = p.locator(".mg-console form[role=search] input");
		await search.fill(marker);
		await search.press("Enter");
		await expect(row).toContainText("1 / 1");
		await button(row, t("撤销链接", "Revoke link")).click();
		await button(modal, t("确认撤销", "Confirm revocation")).click();
		await expect(row).toHaveCount(0);
		await expect(p.locator(".mg-items")).toContainText(
			t("未找到匹配的邀请", "No matching invitations"),
		);
		assert.equal(failures.length, 0);
		console.log(
			"PASS",
			width,
			owner.language,
			"native modules, operator protection, projects, enrollment, search and revoke",
		);
	} finally {
		await p.context().close();
		await guest.context().close();
	}
}
try {
	for (const [w, i] of [
		[1366, 0],
		[390, 1],
		[320, 0],
	])
		await run(w, owners[i]);
} catch (error) {
	// Preserve the phase and the assertion location, never log invitation URLs, DOM, or credentials.
	console.error(
		"Browser check stopped at",
		failures.slice(0, 3),
		step,
		error.name,
		String(error.stack).match(/actions\.mjs:\d+:\d+/)?.[0] ?? "",
		String(error.stack).match(/eval\d*\]:\d+:\d+/)?.[0] ?? "",
		String(error.message).startsWith("overflow in") ? error.message : "",
	);
	process.exitCode = 1;
} finally {
	await browser.close();
}

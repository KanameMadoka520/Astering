// Real browser interactions for the historical E001–E004 workflows.
// Credentials, invitation fragments and bodies never go to logs or snapshots.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";

export async function accountActions({
	p,
	width,
	t,
	pair,
	expect,
	button,
	phase,
}) {
	const modal = p.locator("dialog[open]");
	const search = p.locator(".mg-console input[type=search]");
	const member = p.locator(".mg-items article").filter({ hasText: pair.named });
	const open = async () => {
		await search.fill(pair.named);
		await search.press("Enter");
		await button(member, t("管理", "Manage")).click();
		await expect(modal).toBeVisible();
	};
	phase("member role protection");
	await open();
	const choose = modal.locator("select").first();
	await choose.selectOption("password");
	const confirm = modal.locator("input[autocapitalize=off]");
	const inputs = modal.locator("input[autocomplete=new-password]");
	await expect(inputs).toHaveCount(2);
	for (const input of await inputs.all()) await input.fill(pair.changed);
	const set = button(modal, t("设置新密码", "Set password"));
	await expect(set).toBeDisabled();
	await confirm.fill(pair.named);
	phase("commit credential change");
	const changed = p.waitForResponse(
		(r) => r.request().method() === "PATCH" && r.url().endsWith("/password"),
	);
	await set.click();
	assert.equal((await changed).status(), 200);
	await expect(modal).toHaveCount(0);
	await p.reload();
	await open();
	await choose.selectOption("status");
	const status = modal.locator("select").nth(1);
	await status.selectOption("2");
	await confirm.fill(pair.named);
	const toggle = button(modal, t("修改状态", "Change status"));
	const update = async () => {
		const reply = p.waitForResponse(
			(r) => r.request().method() === "PATCH" && r.url().endsWith("/status"),
		);
		await toggle.click();
		assert.equal((await reply).status(), 200);
		await expect(modal).toHaveCount(0);
	};
	phase("status survives reload");
	await update();
	await p.reload();
	await open();
	await choose.selectOption("status");
	phase("disabled member after reload");
	await expect(modal.locator("p").first()).toContainText(
		t("已停用", "Disabled"),
	);
	await expect(status).toBeVisible();
	assert.equal(
		await status.evaluate((el) =>
			Array.from(el.options).some((opt) => opt.value === "2" && opt.disabled),
		),
		true,
	);
	phase("restore access");
	await status.selectOption("0");
	await confirm.fill(pair.named);
	await update();
}

export async function ownership({
	p,
	width,
	t,
	pair,
	expect,
	button,
	phase,
	shot,
}) {
	const owner = p.locator("input[name=project-owner]");
	const more = p.locator(".project-form .advanced");
	const search = p.locator(".mg-search-row input[type=search]");
	const articles = p.locator(".mg-items article");
	const titles = articles.locator("strong");
	const form = p.locator(".project-form");
	const opt = p.locator("#owner-filters");
	const expand = async () => {
		if (width < 500 && !(await opt.isVisible())) await more.click();
		await expect(opt).toBeVisible();
	};
	const apply = async () => {
		const target =
			width < 500
				? ".project-form .compact-submit"
				: ".mg-search-row button[type=submit]";
		await p.locator(target).click();
	};
	phase("filter by title");
	await search.fill(pair.key);
	await search.press("Enter");
	await expect(titles).toHaveText([pair.z, pair.a]);
	phase("find owner by name");
	await expand();
	await owner.fill(pair.named.slice(0, -1));
	await button(form, new RegExp("^@" + pair.named + " ")).click();
	await expect(form.locator(".mg-tag")).toContainText("@" + pair.named);
	await expect(titles).toHaveText([pair.z, pair.a]);
	await shot(p, "filtered", width);
	phase("ascending and descending title");
	await expand();
	await opt.locator("select").first().selectOption("title");
	await opt.locator("select").nth(1).selectOption("asc");
	await apply();
	await expect(titles).toHaveText([pair.a, pair.z]);
	await expand();
	await opt.locator("select").nth(1).selectOption("desc");
	await apply();
	await expect(titles).toHaveText([pair.z, pair.a]);
	phase("reject wrong owner confirmation");
	const row = articles.filter({ hasText: pair.z });
	await button(row, t("转交项目", "Transfer project")).click();
	const modal = p.locator("dialog[open]");
	const recipient = modal.locator("input[type=search]");
	await recipient.fill(pair.recipient);
	await recipient.press("Enter");
	await button(
		modal.locator("article").filter({ hasText: pair.recipient }),
		t("选择", "Choose"),
	).click();
	const confirm = modal.locator("input");
	await confirm.fill(pair.named);
	const move = button(modal, t("确认转交", "Confirm transfer"));
	await expect(move).toBeDisabled();
	await confirm.fill(pair.recipient);
	await shot(p, "transfer", width);
	phase("commit transfer and reread");
	const saved = p.waitForResponse(
		(r) => r.request().method() === "PATCH" && r.url().endsWith("/owner"),
	);
	await move.click();
	assert.equal((await saved).status(), 200);
	await expect(modal).toHaveCount(0);
	await expect(titles).toHaveText([pair.a]);
	await p.reload();
	await search.fill(pair.z);
	await search.press("Enter");
	await expect(titles).toHaveText([pair.z]);
	await expect(row).toContainText("@" + pair.recipient);
}

export async function switchFragment(guest, home, link, expect, phase) {
	phase("invalid invitation");
	const invalid = randomBytes(32).toString("hex");
	const path = home + "/api/v2/invite-links/check";
	const rejected = guest.waitForResponse((r) => r.url() === path);
	await guest.goto(home + "/register#invite-link=" + invalid);
	assert.equal((await rejected).status(), 404);
	await expect(
		guest.getByText(/邀请.*失效|邀请.*不可用|invitation is unavailable/i),
	).toBeVisible();
	await expect(guest.locator("input[type=email]")).toHaveCount(0);
	phase("new fragment wins while first request pending");
	const first = randomBytes(32).toString("hex");
	const { promise: received, resolve: ready } = Promise.withResolvers();
	const { promise: released, resolve: release } = Promise.withResolvers();
	const { promise: ended, resolve: done } = Promise.withResolvers();
	const handler = async (route) => {
		if (route.request().postDataJSON().token !== first) return route.continue();
		try {
			const rejection = await route.fetch({ maxRedirects: 0 });
			assert.equal(rejection.status(), 404);
			ready();
			await released;
			// A browser may cancel the stale request when its form unmounts.
			try {
				await route.fulfill({ response: rejection });
			} catch {}
		} finally {
			done();
		}
	};
	await guest.route(path, handler);
	try {
		await guest.goto(home + "/register#invite-link=" + first);
		await Promise.race([received, ended]);
		const newest = guest.waitForResponse(
			(r) => r.url() === path && r.request().postDataJSON().token !== first,
		);
		await guest.evaluate((f) => {
			location.hash = f;
		}, new URL(link).hash);
		assert.equal((await newest).status(), 200);
		await expect(
			guest.getByText("Polaris studio", { exact: true }),
		).toBeVisible();
		release();
		await ended;
		await guest.evaluate(
			() =>
				new Promise((r) =>
					requestAnimationFrame(() => requestAnimationFrame(r)),
				),
		);
		await expect(
			guest.getByText("Polaris studio", { exact: true }),
		).toBeVisible();
		await expect(guest.locator("input[type=email]")).toBeVisible();
		assert.equal(new URL(guest.url()).hash, "");
	} finally {
		release();
		await guest.unroute(path, handler);
	}
}

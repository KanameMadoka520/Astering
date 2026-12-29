import assert from "node:assert/strict";
import {
  base,
  expect,
  flow,
  protect,
  signIn,
  users,
} from "./sharing-flow-lab.mjs";

const user = users[0];
protect(user.username);
const focusDate = "2027-01-07";
const calendar = (view, date = focusDate) =>
  "/calendar?" +
  new URLSearchParams({
    view,
    date,
    project: user.project,
    zoom: "100",
    at: "09:15",
  });
const event = (page, task) =>
  page
    .locator(".event")
    .filter({ has: page.getByText(task.title, { exact: true }) });
const visualOrder = (label, first, last) =>
  label.evaluate(
    (element, { first, last }) => {
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      const nodes = [];
      while (walker.nextNode()) nodes.push(walker.currentNode);
      const position = (text) => {
        const node = nodes.find((node) => node.textContent.includes(text));
        if (!node) throw new Error("Expected rendered text fragment");
        const range = document.createRange();
        const offset = node.textContent.indexOf(text);
        range.setStart(node, offset);
        range.setEnd(node, offset + text.length);
        const { x, y } = range.getBoundingClientRect();
        return { x, y };
      };
      return {
        text: element.textContent.trim().replace(/\s+/g, " "),
        direction: getComputedStyle(element).direction,
        start: position(first),
        end: position(last),
      };
    },
    { first, last },
  );

function assertOrder({ text, direction, start, end }, expected) {
  assert.equal(text, expected);
  assert.equal(direction, "ltr");
  assert.ok(
    start.y < end.y - 2 || (Math.abs(start.y - end.y) < 2 && start.x < end.x),
    "The first fragment must appear before the last fragment on screen",
  );
}

function assertRuler({ viewport, hours, right }) {
  assert.ok(
    Math.abs(right - (hours.x + hours.w)) <= 2,
    "The ruler sticks to the right edge",
  );
  assert.ok(hours.x >= viewport.x, "The full ruler is visible");
}

await flow(
  "Arabic calendar geometry and read-only interactions",
  async (context) => {
    for (const width of [390, 1366]) {
      const actor = await context(width, undefined, "en-US");
      const { page, client } = actor;
      const writes = [];
      page.on("request", (request) => {
        const path = new URL(request.url()).pathname;
        if (
          /^\/api\/v2\/(?:tasks|projects)(?:\/|$)/.test(path) &&
          !["GET", "HEAD"].includes(request.method())
        )
          writes.push(request.method());
      });
      await signIn(client, user);
      await page.goto(calendar("week"));
      await expect(page.locator("html")).toHaveAttribute("lang", "ar-SA");
      await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
      const timeline = page.locator("[data-voice-scroll=timeline]");
      const target = event(page, user.tasks[0]);
      await expect(target).toHaveCount(1);
      await expect(timeline.locator(".axis")).toHaveCount(7);
      await expect(timeline.locator("time[data-voice-time]")).toHaveAttribute(
        "datetime",
        /^2027-01-07T09:15/,
      );
      const measure = () =>
        timeline.evaluate((v, title) => {
          const rect = (item) => {
            const { x, y, width, height } = item.getBoundingClientRect();
            return {
              x: Math.round(x),
              y: Math.round(y),
              w: Math.round(width),
              h: Math.round(height),
            };
          };
          const axes = [...v.querySelectorAll(".axis")];
          const headings = [...v.querySelectorAll(".heading")];
          const task = [...v.querySelectorAll(".event")].find(
            (item) => item.querySelector("b")?.textContent === title,
          );
          const caption = task.querySelector("b");
          const clock = task.querySelector("small");
          const ruler = v.querySelector(".hours");
          return {
            viewport: rect(v),
            right: Math.round(v.getBoundingClientRect().right),
            hours: rect(ruler),
            dateHeaders: axes.map((item, index) => [
              item.dataset.timelineDate,
              rect(item).x,
              rect(headings[index]).x,
            ]),
            xScroll: v.scrollLeft,
            yScroll: v.scrollTop,
            totalWidth: v.scrollWidth,
            totalHeight: v.scrollHeight,
            task: rect(task),
            caption: rect(caption),
            clock: rect(clock),
            taskDir: getComputedStyle(caption).direction,
            documentOverflow: document.documentElement.scrollWidth - innerWidth,
          };
        }, user.tasks[0].title);
      const initial = await measure();
      await actor.screenshot(width + "-week-initial");
      console.log("RTL_INITIAL", JSON.stringify({ width, ...initial }));
      assertRuler(initial);
      assert.equal(initial.documentOverflow, 0);
      assert.ok(
        initial.task.x >= initial.viewport.x &&
          initial.task.x + initial.task.w <= initial.hours.x,
        "The date from the cold navigation and its task fit between the viewport edge and the ruler",
      );
      assert.ok(
        initial.task.y >= initial.viewport.y &&
          initial.task.y + initial.task.h <=
            initial.viewport.y + initial.viewport.h,
        "The cold time is visible",
      );
      for (const [index, [, axis, header]] of initial.dateHeaders.entries()) {
        assert.ok(
          Math.abs(axis - header) <= 1,
          "Date headers align to their scales",
        );
        if (index)
          assert.ok(
            initial.dateHeaders[index - 1][1] > axis,
            "The dates run right to left",
          );
      }
      const initialClock = await visualOrder(
        target.locator("small"),
        "09:15",
        "10:30",
      );
      assertOrder(initialClock, "09:15–10:30");
      const bounds = await timeline.boundingBox();
      await page.mouse.move(
        bounds.x + bounds.width / 2,
        bounds.y + bounds.height / 2,
      );
      await page.mouse.wheel(width < 600 ? -250 : 0, 400);
      await expect
        .poll(async () => (await measure()).yScroll)
        .toBeGreaterThan(initial.yScroll);
      const afterScroll = await measure();
      await actor.screenshot(width + "-week-after-scroll");
      assertRuler(afterScroll);
      assert.ok(
        Math.abs(afterScroll.hours.x - initial.hours.x) <= 2,
        "Horizontal panning keeps the ruler in view",
      );
      if (width < 600)
        assert.ok(
          afterScroll.xScroll < initial.xScroll - 60,
          "Native panning changes the RTL offset",
        );
      await target.scrollIntoViewIfNeeded();
      const beforeOpen = await measure();
      await (width < 600 ? target.tap() : target.click());
      const detail = page.locator("dialog.detail");
      await expect(detail).toBeVisible();
      await expect(
        detail.getByText(user.tasks[0].title, { exact: true }).first(),
      ).toBeVisible();
      await actor.screenshot(width + "-task-detail");
      await page.keyboard.press("Escape");
      await expect(detail).toHaveCount(0);

      const slot = (date) =>
        timeline
          .locator(`[data-timeline-date="${date}"]`)
          .getByRole("button", {
            name: "Schedule · " + date + " 09:00",
            exact: true,
          });
      const here = slot(focusDate);
      const right = slot("2027-01-06");
      const left = slot("2027-01-08");
      await here.focus();
      const hereX = (await here.boundingBox()).x;
      assert.ok(
        (await right.boundingBox()).x > hereX &&
          (await left.boundingBox()).x < hereX,
      );
      await page.keyboard.press("ArrowRight");
      await expect(right).toBeFocused();
      await page.keyboard.press("ArrowLeft");
      await expect(here).toBeFocused();
      await page.keyboard.press("ArrowLeft");
      await expect(left).toBeFocused();
      const beforeShift = await measure();
      assertRuler(beforeShift);
      const arrows = page.locator(".steps .icon-key");
      await expect(arrows).toHaveCount(2);
      const arrowLabels = await arrows.evaluateAll((elements) =>
        elements.map((button) => ({
          text: button.getAttribute("aria-label"),
          x: Math.round(button.getBoundingClientRect().x),
          path: button.querySelector("path")?.getAttribute("d"),
        })),
      );
      assert.ok(arrowLabels[0].x > arrowLabels[1].x);
      assert.equal(arrowLabels[0].text, "Previous period");
      assert.equal(arrowLabels[0].path, "m9 18 6-6-6-6");
      assert.equal(arrowLabels[1].text, "Next period");
      assert.equal(arrowLabels[1].path, "m15 18-6-6 6-6");
      await arrows.nth(1).click();
      await expect(
        timeline.locator('[data-timeline-date="2027-01-14"]'),
      ).toHaveCount(1);
      await expect(event(page, user.tasks[4])).toHaveCount(1);
      await arrows.nth(0).click();
      await expect(
        timeline.locator('[data-timeline-date="2027-01-07"]'),
      ).toHaveCount(1);
      await expect(target).toHaveCount(1);
      await expect
        .poll(async () =>
          Math.abs((await measure()).xScroll - beforeShift.xScroll),
        )
        .toBeLessThan(3);
      await arrows.nth(0).click();
      await expect(
        timeline.locator('[data-timeline-date="2027-01-02"]'),
      ).toHaveCount(1);
      await expect(event(page, user.tasks[3])).toHaveCount(1);

      await page.goto(calendar("month"));
      const cell = (date) =>
        page.locator(`.calendar-content.month [data-day="${date}"]`);
      await expect(cell(focusDate)).toBeVisible();
      const dateRects = await Promise.all(
        ["2027-01-06", focusDate, "2027-01-08"].map(
          async (date) => (await cell(date).boundingBox()).x,
        ),
      );
      assert.ok(dateRects[0] > dateRects[1] && dateRects[1] > dateRects[2]);
      await cell(focusDate).focus();
      await cell(focusDate).press("ArrowRight");
      await expect(cell("2027-01-06")).toBeFocused();
      await page.keyboard.press("ArrowLeft");
      await expect(cell(focusDate)).toBeFocused();
      await page.keyboard.press("ArrowLeft");
      await expect(cell("2027-01-08")).toBeFocused();
      await cell(focusDate).click();
      const agenda = page.locator(".calendar-content.month aside");
      const late = agenda.getByRole("button", { name: /فحص منظار المحطة/ });
      await expect(
        late.getByText(user.tasks[1].title, { exact: true }),
      ).toBeVisible();
      assert.equal(
        await late
          .locator("strong")
          .evaluate((name) => getComputedStyle(name).direction),
        "rtl",
      );
      const monthClock = await visualOrder(
        late.locator("time"),
        "20:00",
        "21:00",
      );
      assertOrder(monthClock, "20:00–21:00");
      await actor.screenshot(width + "-month");
      const summary = agenda.locator(".stats > div").first();
      const monthStats = await visualOrder(
        summary.or(summary.locator("bdi")).last(),
        "2",
        "events",
      );
      assertOrder(monthStats, "2 events · Busy 2 h 15 min");
      assert.equal(new URL(page.url()).origin, base);
      assert.deepEqual(writes, []);
      console.log(
        "RTL_CALENDAR",
        JSON.stringify({
          width,
          initial,
          afterScroll,
          beforeOpen,
          beforeShift,
          arrows: arrowLabels,
          monthX: dateRects,
          initialClock,
          monthClock,
          monthStats,
          writes: writes.length,
        }),
      );
    }
  },
);

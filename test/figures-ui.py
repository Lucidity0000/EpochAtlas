"""After npm run build, verify that frozen figures load only on demand."""
import csv
import os
import sys
from pathlib import Path
from subprocess import PIPE, Popen, run
from tempfile import TemporaryDirectory

from playwright.sync_api import sync_playwright

ROOT = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else Path(__file__).resolve().parents[1]
FIXTURE = """
import { open } from './core/catalog.mjs'
const catalog = open()
const ctx = catalog.context('transformer')
const freeze = (name, runs, args = {}) => ctx.dispatch('plot.save', {
  name, runs, metrics: ['val_accuracy'], x: 'epoch', freeze: true, ...args
})
// R004 is selected in the query but has no observations in this range.
await freeze('Recorded peak', ['R004', 'R006'], {xLow: 75, xHigh: 75, pinned: true})
await freeze('Initial reading', ['R004'], {xLow: 0, xHigh: 0})
ctx.edit(p => {
  p.runs[3].points = Array.from({length: 4096}, (_, epoch) => ({epoch, values: {val_accuracy: epoch / 100}}))
})
await freeze('Long history', ['R007'])
ctx.edit(p => {
  p.runs[3].points = []
  p.runs[0].logs = "Console from R004"
  p.runs[0].telemetry = [{host: "trainer", cpu: 0.3}]
  p.runs[1].logs = "Unrelated console"
  p.runs[2].points.find(pt => pt.epoch === 75).values.val_accuracy = 11
})
catalog.close()
"""


def check(page, url):
    reads = []

    def intercept(route):
        request = route.request.post_data_json
        if request["action"] == "plot.get":
            reads.append(request["args"]["id"])
            if len(reads) == 1:
                route.fulfill(status=400, json={"error": "Temporary read failure"})
                return
        route.continue_()

    def button(name):
        return page.get_by_role("button", name=name, exact=True)

    page.set_default_timeout(10000)
    page.route("**/api", intercept)
    with page.expect_response(lambda r: r.url.endswith("/api") and r.request.post_data_json["action"] == "get") as initial:
        page.goto(url)
    snapshot = initial.value.json()
    peak, first, history = snapshot["project"]["plots"]
    for plot in (peak, first, history):
        assert plot["frozenDeferred"]
        assert not {"frozen", "definitions", "frozenRuns"}.intersection(plot)
    assert sum(len(block) for block in snapshot["blocks"].values()) < 100
    assert all("logs" not in r and "telemetry" not in r for r in snapshot["project"]["runs"])
    button("Recorded peak").wait_for()
    assert reads == []

    # A queue monitor keeps only metadata. Opening the run still restores
    # the exact diagnostics, without loading every other job's console.
    def snapshot_for(navigate):
        with page.expect_response(lambda r: r.url.endswith("/api") and
                                  r.request.post_data_json["action"] == "get") as data:
            navigate()
        return data.value.json()

    nav = page.locator("nav")
    queue = snapshot_for(lambda: nav.get_by_text("Queue", exact=True).click())
    assert queue["metadataOnly"] and "blocks" not in queue
    assert all("points" not in r for r in queue["project"]["runs"])
    nav.get_by_text("Overview", exact=True).click()
    row = page.locator(".recentTable").get_by_text("R004", exact=True)
    row.wait_for()
    detail = snapshot_for(row.click)
    assert detail["onlyRun"] == "R004"
    assert detail["blocks"] == {}
    assert detail["project"]["runs"][0]["logs"] == "Console from R004"
    assert all("points" not in r for r in detail["project"]["runs"][1:])
    assert "logs" not in detail["project"]["runs"][1]
    button("Console").click()
    page.get_by_text("Console from R004", exact=True).wait_for()
    # Comparing a different run needs its points. Returning must restore
    # the original tab and selection and drop the extra blocks again.
    main = page.locator("main")
    main.get_by_role("button", name="Checkpoints", exact=True).click()
    chosen = main.get_by_label("Select R004-E40", exact=True)
    chosen.check()
    compare = snapshot_for(main.get_by_role("button", name="Compare", exact=True).click)
    assert "points" in compare["project"]["runs"][2]
    dialog = page.get_by_role("dialog", name="Compare checkpoints")
    dialog.get_by_label("Add checkpoint").select_option("R006-E75")
    dialog.locator("tr").filter(has_text="R006-E75").get_by_text("11.0%", exact=True).wait_for()
    limited = snapshot_for(lambda: page.keyboard.press("Escape"))
    assert limited["onlyRun"] == "R004" and limited["blocks"] == {}
    assert chosen.is_checked()
    button("Notes").click()
    snapshot_for(button("Add note").click)
    page.get_by_role("dialog", name="New journal entry").wait_for()
    snapshot_for(lambda: page.keyboard.press("Escape"))
    main.get_by_role("button", name="Quick Plot", exact=True).click()
    page.get_by_text("Source data · 21", exact=True).wait_for()
    nav.get_by_text("Overview", exact=True).click()

    # A failed read cannot silently plot the changed live observation.
    button("Recorded peak").click()
    page.get_by_text("Temporary read failure", exact=True).wait_for()
    assert page.locator(".plot-chart").count() == 0
    button("Retry").click()
    page.get_by_text("Source data · 1", exact=True).wait_for()
    with page.expect_download() as captured:
        button("CSV").click()
    with captured.value.path().open() as source:
        rows = list(csv.DictReader(source))
    assert len(rows) == 1 and rows[0]["run"] == "R006" and float(rows[0]["value"]) == 94.8
    assert reads == [peak["id"], peak["id"]]
    button("Open live version").click()
    page.locator(".plot-rows").get_by_role("button", name="11", exact=True).wait_for()

    # Linking a journal entry should read only matching figure IDs.
    page.locator("nav").get_by_text("Research journal", exact=True).click()
    button("New entry").click()
    dialog = page.get_by_role("dialog")
    dialog.locator('textarea[name="text"]').fill("Keep this starting point")
    button("Link evidence").click()
    dialog.locator('select:has(option[value="figure"])').select_option("figure")
    choices = dialog.get_by_label("Figure evidence")
    choices.wait_for()
    assert choices.locator("option").all_text_contents() == ["Choose figure", "Initial reading"]
    choices.select_option(first["id"])
    button("Save note").click()
    page.locator("button.ref").filter(has_text="Initial reading").wait_for()
    assert reads == [peak["id"], peak["id"]]
    page.locator("button.ref").filter(has_text="Initial reading").click()
    page.locator(".plot-rows").get_by_role("button", name="76", exact=True).wait_for()
    button("Long history · Frozen").click()
    page.get_by_text("Source data · 4096", exact=True).wait_for()
    assert reads == [peak["id"], peak["id"], first["id"], history["id"]]


def main():
    with TemporaryDirectory() as tmp, sync_playwright() as runner:
        env = {**os.environ, "MLM_HOME": tmp}
        run(["node", "--input-type=module", "-e", FIXTURE], cwd=ROOT, env=env, check=True)
        proc = Popen(["node", "cli.mjs", "serve"], cwd=ROOT, stdout=PIPE, text=True, env=env)
        try:
            browser = runner.chromium.launch(executable_path=os.environ.get("CHROMIUM", "/usr/bin/chromium"))
            page = browser.new_page(viewport={"width": 1280, "height": 960})
            errors = []
            page.on("pageerror", lambda exc: errors.append(str(exc)))
            check(page, proc.stdout.readline().strip())
            assert not errors, errors
            browser.close()
            print("Deferred figures and journal links passed")
        finally:
            proc.terminate()
            proc.wait()


if __name__ == "__main__":
    main()

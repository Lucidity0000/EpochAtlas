"""After npm run build, check bounded tables and exact chart hits on a long run."""
import json
import os
import sys
from pathlib import Path
from subprocess import PIPE, Popen, run
from tempfile import TemporaryDirectory

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
# Observe the lifetime of an actual catalog row, independent of Chromium's
# allocator, machine RAM, and the size of the browser's own caches.
WATCH_HISTORY = """
const read = Response.prototype.json
Response.prototype.json = async function() {
  const data = await read.call(this)
  const row = data.blocks && Object.values(data.blocks)[0]?.[0]
  if (row && !window.historySample) window.historySample = new WeakRef(row)
  return data
}
"""
FIXTURE = """
import { open } from './core/catalog.mjs'
const catalog = open()
catalog.context('transformer').edit((p) => {
  const r = p.runs[0]
  p.runs = [r]
  p.baseline = r.id
  p.notes = []
  r.checkpoints = []
  r.points = Array.from({length: 40000}, (_, i) => {
    const step = i + 1, point = {step, values: {val_accuracy: step === 20000 ? 99 : 50}}
    if (step === 18000) point.values = {}
    if (step % 40 === 0) {
      point.checkpoint = 'state-' + step
      r.checkpoints.push({id: point.checkpoint, step, files: [], complete: true})
    }
    return point
  })
})
catalog.close()
"""


def check(page):
    page.set_default_timeout(10000)
    page.locator("nav").get_by_text("Checkpoints", exact=True).click()
    main = page.locator("main")
    pages = main.get_by_role("group", name="Checkpoints pages")
    pages.get_by_text("1–40 of 1000").wait_for()
    assert main.locator("tbody tr").count() == 40
    main.get_by_label("Select state-40", exact=True).check()
    pages.get_by_role("button", name="Last").click()
    main.get_by_label("Select state-40000").check()
    selected = main.locator("table").last
    assert selected.locator("tbody tr").count() == 2
    assert selected.get_by_text("state-40", exact=True).is_visible()
    assert selected.get_by_text("state-40000", exact=True).is_visible()
    # Bulk actions span all pages, including when there is already a partial selection.
    main.get_by_label("Select all", exact=True).check()
    main.get_by_text("1000 saved states · 1000 selected").wait_for()
    assert main.locator("tbody tr").count() == 80
    main.get_by_role("button", name="Latest", exact=True).click()
    assert selected.locator("tbody tr").count() == 1
    assert selected.get_by_text("state-40000", exact=True).is_visible()
    main.get_by_role("button", name="Best", exact=True).click()
    assert selected.get_by_text("state-20000", exact=True).is_visible()

    # The gap at step 18000 splits the line. Hover and click after the gap
    # must still refer to the original checkpoint, even after downsampling.
    page.locator("nav").get_by_text("Quick Plot", exact=True).click()
    chart = page.locator(".plot-chart")
    peak = chart.locator("[data-point]").filter(has_text="state-20000").locator("circle").last
    peak.hover()
    assert chart.locator(".tooltip").inner_text().endswith("state-20000")
    peak.click()
    page.get_by_role("dialog", name="R004 · state-20000").wait_for()
    page.keyboard.press("Escape")
    page.get_by_text("Source data · 40000").wait_for()
    page.locator(".plot-controls select").first.select_option("bar")
    chart.locator("rect[data-point]").click()
    page.get_by_role("dialog", name="R004 · state-20000").wait_for()


def check_refresh(page, env):
    page.keyboard.press("Escape")
    page.locator("nav").get_by_text("Overview", exact=True).click()

    def refresh(action, payload):
        def project_read(response):
            return response.url.endswith("/api") and response.request.post_data_json["action"] == "get"
        with page.expect_response(project_read, timeout=12000) as changed:
            run(["node", "cli.mjs", "call", action, json.dumps(payload), "--human"],
                cwd=ROOT, env=env, check=True, stdout=PIPE)
        return changed.value.json()

    # Another client starts a job. The original 40k rows are already cached.
    registered = refresh("run.register", {"run": "live", "experiment": "Live test"})
    assert registered["blocks"] == {}
    assert page.evaluate("!!window.historySample.deref()")
    page.locator(".overviewChart").get_by_text("live · running", exact=True).wait_for()
    with page.expect_response(lambda r: r.url.endswith("/api") and
                              r.request.post_data_json["action"] == "get" and
                              r.request.post_data_json["args"].get("onlyRun") == "live") as opened:
        page.locator(".recentTable").get_by_text("live", exact=True).click()
    detail = opened.value.json()
    assert detail["blocks"] == {}
    assert all("points" not in r for r in detail["project"]["runs"] if r["id"] != "live")
    page.get_by_text("No matching values. Check the selected axis and measurements.").wait_for()
    page.request_gc()
    assert page.evaluate("!window.historySample.deref()"), "Run retained another run's 40k observations"
    added = refresh("run.metric", {"run": "live", "compact": True, "step": 1, "values": {"val_loss": 0.25}})
    assert added["onlyRun"] == "live"
    assert len(added["blocks"]) == 1 and len(next(iter(added["blocks"].values()))) == 1
    page.get_by_role("img", name="Validation loss by step").wait_for()
    assert page.get_by_label("Observation metric").input_value() == "val_loss"
    assert added["project"]["metric"] == "val_accuracy"

    # Hold a comparison read open while returning to the queue.
    page.evaluate("""() => {
      const original = window.fetch
      window.fetch = (url, options) => {
        if (url === '/api') {
          const {action, args} = JSON.parse(options.body)
          if (action === 'get' && !args.onlyRun && !args.metadataOnly) {
            document.body.dataset.catalogRead = 'pending'
            return new Promise((_, reject) => options.signal.addEventListener('abort', () => {
              document.body.dataset.catalogRead = 'aborted'
              reject(options.signal.reason)
            }, {once: true}))
          }
        }
        return original(url, options)
      }
    }""")
    page.locator("nav").get_by_text("Compare", exact=True).click()
    page.locator('body[data-catalog-read="pending"]').wait_for()
    page.locator("nav").get_by_text("Queue", exact=True).click()
    page.locator('body[data-catalog-read="aborted"]').wait_for()
    page.get_by_label("Filter job status").wait_for()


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
            page.add_init_script(WATCH_HISTORY)
            page.goto(proc.stdout.readline().strip())
            check(page)
            check_refresh(page, env)
            assert not errors, errors
            browser.close()
            print("Large catalog selection and chart interactions passed")
        finally:
            proc.terminate()
            proc.wait()


if __name__ == "__main__":
    if len(sys.argv) > 1:
        ROOT = Path(sys.argv[1]).resolve()
    main()

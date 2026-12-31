"""Headless desktop workflow. Run after npm run build with Chromium and Playwright."""
from pathlib import Path
from subprocess import Popen, PIPE
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit
import csv
import json
import os
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]

def check(page, tmp):
    page.set_default_timeout(5500)
    def nav(name):
        page.locator("nav").get_by_text(name, exact=True).click()
    def button(name):
        page.get_by_role("button", name=name, exact=True).first.click()
    def wait(text):
        page.get_by_text(text, exact=True).first.wait_for()
    def export(name):
        with page.expect_download() as capture:
            button(name)
        dest = tmp / capture.value.suggested_filename
        capture.value.save_as(dest)
        assert dest.stat().st_size > 100
        return dest
    wait("94.8%")
    # The project summary links back to the exact records behind each number.
    wait("Trained from scratch for 100 epochs. Accuracy peaked at epoch 75.")
    axis = page.locator(".overviewChart svg text").all_text_contents()
    assert all(str(tick) in axis for tick in range(0,101,20))
    page.get_by_role("button", name="GPU time").click()
    wait("GPU time by run")
    page.locator("dialog").get_by_text("R006",exact=True).click()
    wait("Checkpoint growth estimate")
    nav("Overview")
    page.locator(".evidenceLinks").get_by_text("R006 · E100").click()
    wait("R006 · R006-E100")
    page.keyboard.press("Escape")
    page.locator(".recentTable").get_by_text("94.8%",exact=True).click()
    wait("R006 · R006-E75")
    page.keyboard.press("Escape")
    page.locator(".chartFooter").get_by_text("R005",exact=True).click()
    wait("R005 · AdamW optimizer")
    page.locator(".brand").click()
    wait("WSL Ubuntu · 57.6 GB")
    page.get_by_title("Failed and interrupted runs").first.click()
    wait("Failed or interrupted ×")
    assert not page.locator("table").get_by_text("R006",exact=True).count()
    button("Failed or interrupted ×")
    page.locator("table").get_by_text("R006",exact=True).first.wait_for()
    nav("Overview")
    page.locator("table").get_by_text("R007",exact=True).click()
    wait("No matching values. Check the selected axis and measurements.")
    nav("Overview")
    wait("94.8%")
    page.locator("table").get_by_text("R006",exact=True).click()
    wait("R005")
    page.locator(".title").get_by_text("Quick Plot").click()
    page.get_by_text("Validation loss", exact=True).first.click()
    page.get_by_text("Macro F1", exact=True).first.click()
    page.get_by_text("R006 · Epoch 75 · Best", exact=True).click()
    page.get_by_text("R006 · Epoch 100 · Latest", exact=True).click()
    wait("Source data · 6")
    out = list(csv.DictReader(export("CSV").open()))
    assert len(out) == 6 and {d["checkpoint"] for d in out} == {"R006-E75", "R006-E100"}
    assert export("PNG").read_bytes().startswith(b"\x89PNG")
    assert "Validation accuracy" in export("SVG").read_text()
    assert export("PDF").read_bytes().startswith(b"%PDF")
    button("HTML report")
    page.locator("dialog textarea").fill("Review seed 42")
    report = export("Save offline HTML").read_text()
    assert "Review seed 42" in report and "R006-E75" in report and "<script" not in report
    assert "private-sample-003" not in report and "demo-secret-value" not in report
    frozen = page.context.new_page()
    frozen.route("**/*",lambda route:route.abort())
    frozen.set_content(report)
    assert frozen.locator("svg").count() >= 4
    assert frozen.locator("details table").is_hidden()
    frozen.locator("summary").click()
    assert frozen.locator("details table").is_visible()
    frozen.locator("#series0").uncheck()
    assert frozen.locator('[data-series="0"]').first.is_hidden()
    frozen.close()
    button("Save preset")
    page.get_by_text("Freeze source values and definitions", exact=True).click()
    page.get_by_role("dialog").get_by_role("button",name="Save",exact=True).click()
    wait("Plot saved")
    button("Backup preview")
    wait("4.8 GB")
    page.get_by_label("Archive content").select_option("full")
    wait("19.2 GB")
    assert page.get_by_role("button",name="Start backup").count()==0
    button("Close preview")
    wait("Source data · 6")
    button("Compare checkpoints")
    comparison=page.get_by_role("dialog")
    comparison.get_by_text("-0.3 percentage points",exact=True).wait_for()
    comparison.get_by_label("Checkpoint comparison metric").select_option("val_macro_f1")
    comparison.get_by_text("+0.4 percentage points",exact=True).wait_for()
    comparison.get_by_label("Baseline checkpoint").select_option("R006-E100")
    comparison.get_by_text("-0.4 percentage points",exact=True).wait_for()
    with page.expect_download() as captured:
        comparison.get_by_role("button",name="CSV",exact=True).click()
    path=tmp/"comparison.csv"
    captured.value.save_as(path)
    records=list(csv.DictReader(path.open()))
    assert {row["checkpoint"] for row in records}=={"R006-E75","R006-E100"}
    assert {row["metric"] for row in records}=={"val_macro_f1"}
    page.keyboard.press("Escape")
    wait("Source data · 6")
    nav("Settings")
    with page.expect_response(lambda r: r.url.endswith("/api") and
                              r.request.post_data_json["action"] == "get") as refreshed:
        page.locator("label").filter(has_text="Preferred metric").locator("select").select_option("val_macro_f1")
    assert refreshed.value.json()["project"]["metric"] == "val_macro_f1"
    nav("Overview")
    wait("92.7%")
    page.keyboard.press("Control+k")
    page.locator("dialog input").fill("extending")
    page.locator("dialog").get_by_text("R006",exact=True).first.wait_for()
    page.keyboard.press("Escape")
    nav("Compare")
    page.locator("label").filter(has_text="Metric").first.locator("select").select_option("val_accuracy")
    wait("+1.2 percentage points")
    nav("Research journal")
    button("Revise")
    page.locator("dialog textarea").first.fill("Protocol correction, see epoch 75")
    button("Save revision")
    wait("Superseded")
    nav("Overview")
    wait("Protocol correction, see epoch 75")
    for name in ["Runs","Checkpoints","Lineage","Disk map","Drive backups","Agents","Queue","Settings"]:
        nav(name)
        page.get_by_role("heading", level=1, name=name, exact=True).wait_for()
        assert page.locator("body").evaluate("(e)=>e.scrollWidth<=window.innerWidth")
    exported = tmp / "earlier catalog.json"
    source = {
        "id":"transformer", "name":"Earlier study", "metric":"val_accuracy", "baseline":"attempt",
        "metrics":[{"key":"val_accuracy","unit":"%","precision":1}], "files":[],
        "runs":[{"id":"attempt","experiment":"Legacy run","status":"completed",
                 "dataset":"d","split":"A","evaluation":"acc","preprocessing":"p",
                 "observations":[{"metric":"val_accuracy","epoch":5,"value":71.2}]}]
    }
    exported.write_text(json.dumps({"schema":1,"project":source,"revision":1}))
    button("Import earlier catalog")
    page.get_by_label("Source file").fill(str(exported))
    button("Preview import")
    wait("Earlier study")
    button("Import as new project")
    wait("71.2%")
    page.locator("table").get_by_text("attempt", exact=True).click()
    page.get_by_role("heading",name="Legacy run").first.wait_for()
    # Switch projects by opening a checkpoint. Resume the other project's
    # run from the switcher and verify exact file and journal destinations.
    def search(text, kind):
        page.keyboard.press("Control+k")
        box = page.get_by_role("combobox",name="Search catalog")
        box.fill(text)
        page.locator('[role="option"][aria-selected="true"]').filter(has_text=kind).wait_for()
        box.press("Enter")
    search("r006-e75", "Checkpoint")
    wait("R006 · R006-E75")
    page.keyboard.press("Escape")
    page.get_by_role("button",name="Switch project").click()
    page.get_by_role("dialog").get_by_text("Earlier study",exact=True).click()
    page.get_by_role("heading",name="Legacy run").first.wait_for()
    search("R006-E100-weights", "File")
    assert page.locator(".hitFile").inner_text() == "weights.safetensors"
    search("Protocol correction", "Journal")
    page.locator(".hitTarget").get_by_text("Protocol correction, see epoch 75", exact=True).wait_for()
    search("val_loss", "Metric")
    page.get_by_role("heading", name="Quick Plot",exact=True).wait_for()
    page.keyboard.press("Control+k")
    page.get_by_role("combobox",name="Search catalog").fill("weights.safetensors")
    hits = page.locator('[role="option"]')
    hits.first.wait_for()
    page.keyboard.press("ArrowDown")
    assert hits.nth(1).get_attribute("aria-selected") == "true"
    # Refining a search keeps the chosen category until the query is cleared.
    page.locator(".scopes button").filter(has_text="File").click()
    page.get_by_role("combobox", name="Search catalog").fill("R006")
    hits.first.wait_for()
    assert all("File" in item for item in hits.all_text_contents())
    page.get_by_role("combobox", name="Search catalog").clear()
    page.get_by_role("combobox", name="Search catalog").fill("R006")
    hits.first.filter(has_text="Run").wait_for()
    page.keyboard.press("Escape")
    check_editing(page, tmp)


def check_editing(page, tmp):
    def nav(name):
        page.locator("nav").get_by_text(name, exact=True).click()
    def button(name):
        return page.get_by_role("button", name=name, exact=True).first

    nav("Overview")
    button("New run").click()
    dialog = page.get_by_role("dialog", name="New run")
    def field(name):
        return dialog.locator(f'[name="{name}"]')
    assert field("experiment").evaluate("el => el === document.activeElement")
    values = {"experiment": "A draft", "cwd": str(tmp), "command": "python train.py",
              "config": '{"partial":', "inputs": "labels.csv", "seeds": "12, 34"}
    for key, value in values.items():
        field(key).fill(value)
    page.keyboard.press("Control+k")
    assert dialog.is_visible()
    for mode in ("Launch", "Register", "Propose", "Queue"):
        dialog.get_by_role("button", name=mode, exact=True).click()
        assert field("seeds").count() == int(mode == "Queue")
        assert field("command").count() == int(mode in ("Queue", "Launch"))
        assert field("experiment").input_value() == values["experiment"]
    for key, value in values.items():
        assert field(key).input_value() == value
    page.keyboard.press("Escape")
    assert button("New run").evaluate("el => el === document.activeElement")

    nav("Runs")
    page.get_by_label("Select R006").check()
    select_all = page.get_by_label("Select all", exact=True)
    select_all.check()
    page.get_by_placeholder("Search runs, descriptions and tags…").fill("R004")
    select_all.uncheck()
    page.get_by_placeholder("Search runs, descriptions and tags…").clear()
    assert not page.get_by_label("Select R004").is_checked()
    assert page.get_by_label("Select R006").is_checked()
    button("Clear selection").click()
    assert page.locator("main").get_by_role("button", name="Compare", exact=True).is_disabled()

    # A folder import exercises the actual project, scanner, and run table.
    root = tmp / "training"
    for name, value in [("alpha", 0.9), ("beta", 0.15)]:
        folder = root / name
        folder.mkdir(parents=True)
        (folder / "metrics.csv").write_text(f"epoch,val_loss\n1,{value}\n")
    page.locator(".brand").click()
    button("Scan existing folders").click()
    page.get_by_label("Project name").fill("long_project_name_" * 7)
    button("Create and scan").click()
    page.get_by_label("Training folder").fill(str(root))
    assert not page.get_by_role("button", name="Browse", exact=True).count()
    button("Preview scan").click()
    page.get_by_text("2 of 2 runs selected", exact=True).wait_for()
    button("Import selected runs").click()
    sort = page.locator("th").get_by_text("Validation loss")
    sort.click()
    assert page.locator(".runName").all_text_contents() == ["beta", "alpha"]
    sort.click()
    assert page.locator(".runName").all_text_contents() == ["alpha", "beta"]
    nav("Overview")
    for width in (1260, 940, 390):
        page.set_viewport_size({"width": width, "height": 800})
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    page.set_viewport_size({"width": 1260, "height": 850})

    # A failed refresh after a successful write must not invite a duplicate submission.
    nav("Research journal")
    button("New entry").click()
    page.locator('dialog textarea[name="text"]').fill("Saved through a refresh failure")
    writes = []
    interrupted = False
    def interrupt_read(route):
        nonlocal interrupted
        action = route.request.post_data_json["action"]
        if action == "note":
            writes.append(action)
        if writes and not interrupted and action == "get":
            interrupted = True
            route.fulfill(content_type="application/json", body="{")
        else:
            route.fallback()
    page.route("**/api", interrupt_read)
    button("Save note").click()
    page.get_by_text("Action completed. Retrying the catalog refresh…", exact=True).wait_for()
    assert not page.get_by_role("dialog").count()
    page.get_by_text("Saved through a refresh failure", exact=True).wait_for(timeout=10000)
    page.unroute("**/api", interrupt_read)
    assert interrupted and writes == ["note"]

def main():
    with TemporaryDirectory() as tmp, sync_playwright() as runner:
        proc=Popen(["node","cli.mjs","serve"],cwd=ROOT,stdout=PIPE,text=True,env={**os.environ,"MLM_HOME":tmp})
        try:
            url=proc.stdout.readline().strip()
            browser=runner.chromium.launch(executable_path=os.environ.get("CHROMIUM","/usr/bin/chromium"))
            page=browser.new_context(viewport={"width":1260,"height":850}).new_page()
            errors=[]
            # A10. Only the desktop's own loopback server is reachable.
            origin = urlsplit(url)
            def local_only(route):
                target = urlsplit(route.request.url)
                if (target.scheme, target.netloc) == (origin.scheme, origin.netloc):
                    route.continue_()
                else:
                    errors.append("External request during offline workflow")
                    route.abort()
            page.context.route("**/*", local_only)
            page.on("pageerror",lambda err:errors.append(str(err)))
            page.on("console",lambda msg:print(msg.text[:240]) if msg.type in ["warning","error"] else None)
            # Add a private sample and dummy credential to a local run. Neither may enter the report.
            from subprocess import run
            permissions = {"read": False, "annotate": False, "transfer": False, "launch": False}
            run(["node", "cli.mjs", "call", "project.update", json.dumps({"settings":{"permissions":permissions}}),
                 "--human"], cwd=ROOT, env={**os.environ,"MLM_HOME":tmp},check=True,stdout=PIPE)
            run(["node","cli.mjs","call","correct",'{"run":"R006","config":{"prompt":"private-sample-003","token":"demo-secret-value"}}',"--human"],cwd=ROOT,env={**os.environ,"MLM_HOME":tmp},check=True,stdout=PIPE)
            page.goto(url)
            try:
                check(page,Path(tmp))
                assert not errors, errors
            except Exception:
                print(errors, page.locator("body").inner_text()[:900])
                raise
            browser.close()
            print("Desktop workflow passed")
        finally:
            proc.terminate()
            proc.wait()

if __name__=="__main__":
    main()

"""Lokale DBZ-Demo in mobilem WebKit. Keine Gerätefreigabe, keine echten Sitzungen."""
import sys
from datetime import datetime, timedelta, timezone
from playwright.sync_api import sync_playwright


def fixtures():
    now = datetime.now(timezone.utc)
    rows = []
    for i, ayah in enumerate([120, 136, 102]):
        date = (now - timedelta(days=i)).isoformat()
        rows.append(dict(id=f"demo-{i}", startedAt=date, endedAt=date,
                         counts=dict(memory=8), activeSec=60, scope=dict(kind="free"),
                         wordIssues=[dict(kind="omitted_word", word=f"2:{ayah}:6"),
                                     dict(kind="wrong_word", word="2:102:12")]))
    return {"sessions": rows}


def check(browser, base, width, height, fallback):
    ctx = browser.new_context(viewport=dict(width=width, height=height), is_mobile=True,
                              has_touch=True, locale="de-DE", service_workers="block",
                              color_scheme="dark" if width == 414 else "light", device_scale_factor=2)
    try:
        assert ctx.request.post(base + "/api/auth/login", data=dict(
            email="schueler@dbz.de", password="demo1234")).ok
        page = ctx.new_page()
        page.set_default_timeout(12000)
        if fallback:
            page.add_init_script("WebAssembly.validate = () => false")
        page.route("**/api/recitation-sessions?*", lambda route: route.fulfill(json=fixtures()))
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(base + "/#/quran")
        tab = page.get_by_text("Tartil", exact=True).first
        tab.wait_for()
        page.wait_for_timeout(1200)
        for label in ("Später", "Überspringen"):
            dismiss = page.get_by_text(label, exact=True).first
            if dismiss.is_visible():
                dismiss.tap()
        tab.tap()
        training = page.get_by_role("button", name="Training", exact=False).first
        training.tap()
        title = page.get_by_text("Dein Übungsschwerpunkt", exact=True)
        title.wait_for()
        for label, action in [("Wortwahl", "Ayah gezielt üben"), ("Auslassungen", "3 Ayat gezielt üben")]:
            button = page.get_by_role("button", name=label, exact=True)
            button.tap()
            assert button.get_attribute("aria-pressed") == "true"
            assert button.bounding_box()["height"] >= 44
            target = page.get_by_role("button", name=action, exact=True)
            target.wait_for()
            target.scroll_into_view_if_needed()
            assert target.is_disabled() == fallback
            assert target.bounding_box()["x"] + target.bounding_box()["width"] <= width + 1
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        assert title.evaluate("""e => {
          const sheet = e.closest('.dbz-sheet');
          return sheet && getComputedStyle(sheet).backgroundColor.startsWith('rgb(');
        }""")
        assert not errors, errors
        print(width, height, "ohne SIMD" if fallback else "mit SIMD", "OK", flush=True)
    finally:
        ctx.close()


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.webkit.launch()
        for dimensions in [(375, 667, True), (375, 667, False), (414, 896, False),
                           (393, 852, False), (440, 956, False), (820, 1180, False)]:
            check(browser, f"http://127.0.0.1:{int(sys.argv[1])}", *dimensions)
        browser.close()

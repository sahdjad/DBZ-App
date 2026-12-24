"""Lokale DBZ-Demo mit Python Playwright und WebKit testen.

Aufruf mit der Portnummer einer isolierten Demo als Argument.
Simuliert die Capacitor-Schnittstelle, ersetzt keinen Test auf iOS.
"""
import sys

from playwright.sync_api import sync_playwright


def check(browser, base, mode):
    context = browser.new_context(
        viewport={"width": 393, "height": 852}, is_mobile=True,
        has_touch=True, locale="de-DE", service_workers="block",
    )
    try:
        page = context.new_page()
        page.set_default_timeout(10000)
        page.add_init_script("""
            window.Capacitor = {
              isNativePlatform: () => true,
              getPlatform: () => 'ios',
              nativePromise: async (plugin, method) => {
                if (method === 'hide') return;
                if (window.recovered) return {height:80};
                if ('MODE' === 'reject') throw Error('unavailable');
                if ('MODE' === 'hang') return new Promise(() => {});
                return {height:80};
              }
            };
        """.replace("MODE", mode))
        page.goto(base + "/#/login", wait_until="domcontentloaded")
        toggle = page.get_by_role("button", name="Kompatibilitätsmodus")
        toggle.wait_for()
        if mode == "manual":
            toggle.tap()
            page.reload(wait_until="domcontentloaded")
            assert toggle.get_attribute("aria-pressed") == "true"
        page.locator("input[type=email]").fill("schueler@dbz.de")
        page.locator("input[type=password]").fill("demo1234")
        page.locator("button[type=submit]").tap()
        page.wait_for_url(base + "/#/dashboard")
        page.wait_for_timeout(1200)
        for label in ("Später", "Überspringen"):
            dismiss = page.get_by_text(label, exact=True).first
            if dismiss.is_visible():
                dismiss.tap()
        nav = page.locator(".dbz-tabbar")
        for title, path in (("Mehr", "/mehr"), ("Start", "/dashboard")):
            if mode == "ok":
                assert not nav.is_visible()
                page.evaluate("""path => window.dispatchEvent(
                    Object.assign(new Event('dbzTabSelect'), {path}))""", path)
            else:
                nav.get_by_text(title, exact=True).tap()
            page.wait_for_url(base + "/#" + path)
            if mode != "ok":
                nav.wait_for(state="visible")
        if mode == "manual":
            page.goto(base + "/#/konto")
            toggle.tap()
            nav.wait_for(state="hidden")
            toggle.tap()
            nav.wait_for(state="visible")
        if mode in ("reject", "hang"):
            page.goto(base + "/#/konto")
            retry = page.get_by_role("button", name="iOS-Leiste erneut versuchen")
            retry.wait_for()
            assert page.locator("html").get_attribute("data-dbz-tab-fallback") is not None
            for selector in ("header.nav-glass", ".dbz-tabbar"):
                color = page.locator(selector).first.evaluate("e => getComputedStyle(e).backgroundColor")
                assert color.startswith("rgb("), color
            page.evaluate("window.recovered = true")
            retry.tap()
            assert page.locator("html").get_attribute("data-dbz-tab-fallback") is None
            nav.wait_for(state="hidden")
            page.wait_for_function("document.documentElement.style.getPropertyValue('--dbz-tabbar-h') === '80px'")
            page.evaluate("""window.dispatchEvent(new CustomEvent('dbzTabSelect', {detail:{path:'/mehr'}}))""")
            page.wait_for_url(base + "/#/mehr")
        print(mode, "OK")
    finally:
        context.close()


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.webkit.launch()
        for case in ("manual", "reject", "hang", "ok"):
            check(browser, f"http://127.0.0.1:{int(sys.argv[1])}", case)
        browser.close()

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
        if mode != "web":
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
        if mode != "web":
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
        if mode == "web":
            for w,h in [(320,568), (667,375), (390,844)]:
                page.set_viewport_size({"width":w,"height":h})
                nav.get_by_text("Mehr", exact=True).tap()
                page.wait_for_url(base + "/#/mehr")
                page.locator('[data-route="/mehr"]').get_by_placeholder("Bereich suchen").wait_for()
                main = page.locator("main.dbz-scroll")
                page.wait_for_function("""() => {
                    const el = document.querySelector('main.dbz-scroll');
                    const bar = document.querySelector('.dbz-tabbar').getBoundingClientRect();
                    return el.scrollHeight > el.clientHeight &&
                        parseFloat(getComputedStyle(el).scrollPaddingBottom) >= innerHeight - bar.top;
                }""")
                main.evaluate("el => el.scrollTop = el.scrollHeight")
                page.wait_for_function("() => document.querySelector('main.dbz-scroll').scrollTop > 0 && window.scrollY === 0")
                page.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))")
                nav.get_by_text("Mehr", exact=True).tap()
                page.wait_for_function("() => document.querySelector('main.dbz-scroll').scrollTop === 0", polling=100)
                search = page.get_by_placeholder("Bereich suchen")
                search.tap()
                nav.wait_for(state="hidden")
                search.blur()
                nav.wait_for(state="visible")
                nav.get_by_text("Start", exact=True).tap()
                page.wait_for_url(base + "/#/dashboard")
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
        for case in ("web", "manual", "reject", "hang", "ok"):
            check(browser, f"http://127.0.0.1:{int(sys.argv[1])}", case)
        browser.close()

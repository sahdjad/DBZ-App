import UIKit
import WebKit
import Capacitor

// Native Teile der DBZ-App (docs/IOS-APP.md).
//
// Echte iOS-Tab-Leiste: Die Web-Oberfläche meldet ihre Bereiche (Titel,
// SF-Symbol, Pfad, Zähler) über das Plugin „DBZTabBar“; angezeigt wird Apples
// eigene UITabBar. Ab iOS 26 bekommt sie damit das originale Liquid Glass mit
// dem Druck-Effekt (wie WhatsApp). Ein Tippen schickt den Pfad als Ereignis
// „dbzTabSelect“ zurück an die Web-Oberfläche, die dann selbst navigiert.
//
// Aufbau: Die Webansicht füllt den ganzen Bildschirm; die Leiste liegt nur unten
// darüber. Bewusst KEIN UITabBarController: dessen Behälter lagen über der
// Webansicht und haben auf echten Geräten alle Berührungen geschluckt
// (Anmeldeseite reagierte nicht).

final class DBZRootController: UIViewController, UITabBarDelegate {
    let bridgeController = DBZBridgeViewController()
    let tabBar = UITabBar()
    private(set) var paths: [String] = []

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor { traits in
            traits.userInterfaceStyle == .dark
                ? UIColor(red: 0.067, green: 0.102, blue: 0.086, alpha: 1) // #111A16
                : UIColor(red: 0.969, green: 0.965, blue: 0.949, alpha: 1) // #F7F6F2
        }

        // Webansicht: ganzer Bildschirm
        addChild(bridgeController)
        bridgeController.view.frame = view.bounds
        bridgeController.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(bridgeController.view)
        bridgeController.didMove(toParent: self)
        bridgeController.root = self

        // Tab-Leiste: nur unten, über der Webansicht
        tabBar.delegate = self
        tabBar.tintColor = UIColor { traits in
            traits.userInterfaceStyle == .dark
                ? UIColor(red: 0.44, green: 0.77, blue: 0.61, alpha: 1) // #70C49C
                : UIColor(red: 0.03, green: 0.22, blue: 0.18, alpha: 1) // #07382E
        }
        tabBar.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(tabBar)
        NSLayoutConstraint.activate([
            tabBar.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            tabBar.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            tabBar.bottomAnchor.constraint(equalTo: view.bottomAnchor),
        ])
        showBar(false)

        // Nur für Vorführ-Bildschirmfotos im Cloud-Simulator (Umgebungsvariable
        // DBZ_DEMO_TABS=1, siehe .github/workflows/ios.yml) – in der echten App nie gesetzt.
        if ProcessInfo.processInfo.environment["DBZ_DEMO_TABS"] == "1" {
            configure(tabs: [
                ["title": "Start", "symbol": "house", "path": "/dashboard"],
                ["title": "Aufgaben", "symbol": "book", "path": "/aufgaben", "badge": 2],
                ["title": "Qur'an", "symbol": "book.closed", "path": "/quran"],
                ["title": "Nachrichten", "symbol": "bubble.left.and.bubble.right", "path": "/nachrichten", "badge": 5],
                ["title": "Mehr", "symbol": "ellipsis.circle", "path": "/mehr"],
            ], active: 0)
        }
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        // Prüfung im Cloud-Simulator (DBZ_HITTEST=1, siehe ios.yml): Kommt ein Tippen in der
        // Bildschirmmitte wirklich bei der Webansicht an? In der echten App nie gesetzt.
        guard ProcessInfo.processInfo.environment["DBZ_HITTEST"] == "1" else { return }
        DispatchQueue.main.asyncAfter(deadline: .now() + 5) { [weak self] in
            guard let self else { return }
            for (name, y) in [("Mitte", self.view.bounds.midY), ("unten", self.view.bounds.maxY - 150)] {
                let hit = self.view.hitTest(CGPoint(x: self.view.bounds.midX, y: y), with: nil)
                var v = hit, web = false
                while let cur = v { if cur is WKWebView { web = true; break }; v = cur.superview }
                print("DBZ-HITTEST \(name): web=\(web) view=\(hit.map { String(describing: type(of: $0)) } ?? "nil")")
            }
        }
    }

    func showBar(_ visible: Bool) {
        guard tabBar.isHidden == visible else { return }
        tabBar.isHidden = !visible
        tabBar.accessibilityElementsHidden = !visible
    }

    /// Bereiche setzen (vom Plugin aufgerufen, Hauptthread).
    func configure(tabs: [[String: Any]], active: Int, dark: Bool? = nil) {
        // Hell/Dunkel folgt der Wahl in der App (Konto → Darstellung). Nur die Leiste,
        // nicht die Webansicht – sonst bliebe „System“ in der Web-Oberfläche hängen.
        if let dark {
            let style: UIUserInterfaceStyle = dark ? .dark : .light
            if tabBar.overrideUserInterfaceStyle != style { tabBar.overrideUserInterfaceStyle = style }
        }
        let newPaths = tabs.compactMap { $0["path"] as? String }
        guard !tabs.isEmpty, newPaths.count == tabs.count else {
            showBar(false)
            return
        }
        if newPaths != paths || (tabBar.items?.count ?? 0) != tabs.count {
            paths = newPaths
            let items = tabs.enumerated().map { index, tab -> UITabBarItem in
                let symbol = tab["symbol"] as? String ?? "circle"
                let item = UITabBarItem(
                    title: tab["title"] as? String ?? "",
                    image: UIImage(systemName: symbol),
                    selectedImage: UIImage(systemName: symbol + ".fill") ?? UIImage(systemName: symbol)
                )
                item.accessibilityIdentifier = "dbz.tab." + newPaths[index]
                item.tag = index
                return item
            }
            tabBar.setItems(items, animated: false)
        }
        for (index, tab) in tabs.enumerated() where index < (tabBar.items?.count ?? 0) {
            let badge = tab["badge"] as? Int ?? 0
            guard let item = tabBar.items?[index] else { continue }
            let title = tab["title"] as? String ?? ""
            if item.title != title { item.title = title }
            let value = badge > 0 ? (badge > 99 ? "99+" : String(badge)) : nil
            if item.badgeValue != value { item.badgeValue = value }
            let label = badge > 0 ? title + ", " + String(badge) + " ungelesen" : title
            if item.accessibilityLabel != label { item.accessibilityLabel = label }
        }
        // Nur bei echter Änderung neu auswählen – sonst stört es die laufende Druck-Animation.
        let target = (active >= 0 && active < (tabBar.items?.count ?? 0)) ? tabBar.items?[active] : nil
        if tabBar.selectedItem !== target { tabBar.selectedItem = target }
        showBar(true)
    }

    func tabBar(_ tabBar: UITabBar, didSelect item: UITabBarItem) {
        let index = item.tag
        guard index >= 0, index < paths.count else { return }
        UISelectionFeedbackGenerator().selectionChanged()
        // Pfad sauber als JSON kodieren (keine Zeichen aus dem Pfad ungeprüft ins JavaScript).
        guard let json = try? JSONSerialization.data(withJSONObject: ["path": paths[index]]),
              let data = String(data: json, encoding: .utf8) else { return }
        bridgeController.bridge?.triggerWindowJSEvent(eventName: "dbzTabSelect", data: data)
    }

    /// Platz, den die Leiste unten belegt (inkl. Home-Indikator), in Punkten.
    var tabBarHeight: CGFloat {
        view.layoutIfNeeded()
        return tabBar.isHidden ? 0 : view.bounds.height - tabBar.frame.minY
    }
}

final class DBZBridgeViewController: CAPBridgeViewController {
    weak var root: DBZRootController?

    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(DBZTabBarPlugin())
    }
}

@objc(DBZTabBarPlugin)
public class DBZTabBarPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "DBZTabBarPlugin"
    public let jsName = "DBZTabBar"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "setTabs", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "hide", returnType: CAPPluginReturnPromise),
    ]

    private var root: DBZRootController? {
        (bridge?.viewController as? DBZBridgeViewController)?.root
    }

    @objc func setTabs(_ call: CAPPluginCall) {
        let tabs = call.getArray("tabs", JSObject.self) ?? []
        let active = call.getInt("active") ?? 0
        let dark = call.getBool("dark")
        DispatchQueue.main.async {
            guard let root = self.root else { call.reject("Keine Tab-Leiste"); return }
            root.configure(tabs: tabs.map { $0 as [String: Any] }, active: active, dark: dark)
            call.resolve(["height": Double(root.tabBarHeight)])
        }
    }

    @objc func hide(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.root?.showBar(false)
            call.resolve()
        }
    }
}

import UIKit
import Capacitor

// Native Teile der DBZ-App (docs/IOS-APP.md).
//
// Echte iOS-Tab-Leiste: Die Web-Oberfläche meldet ihre Bereiche (Titel,
// SF-Symbol, Pfad, Zähler) über das Plugin „DBZTabBar“; angezeigt wird Apples
// eigene UITabBar in einem UITabBarController. Ab iOS 26 bekommt sie damit
// automatisch das originale Liquid Glass mit dem Druck-Effekt (wie WhatsApp).
// Ein Tippen schickt den Pfad als Ereignis „dbzTabSelect“ zurück an die
// Web-Oberfläche, die dann selbst navigiert. Die Webansicht bleibt eine einzige
// (kein Neuladen beim Tab-Wechsel).

final class DBZRootController: UITabBarController, UITabBarControllerDelegate {
    let bridgeController = DBZBridgeViewController()
    private(set) var paths: [String] = []

    override func viewDidLoad() {
        super.viewDidLoad()
        delegate = self
        view.backgroundColor = UIColor { traits in
            traits.userInterfaceStyle == .dark
                ? UIColor(red: 0.067, green: 0.102, blue: 0.086, alpha: 1) // #111A16
                : UIColor(red: 0.969, green: 0.965, blue: 0.949, alpha: 1) // #F7F6F2
        }
        tabBar.tintColor = UIColor { traits in
            traits.userInterfaceStyle == .dark
                ? UIColor(red: 0.44, green: 0.77, blue: 0.61, alpha: 1) // #70C49C
                : UIColor(red: 0.03, green: 0.22, blue: 0.18, alpha: 1) // #07382E
        }
        // Die Webansicht liegt hinter allen Tabs; die Tab-Inhalte selbst sind leer
        // und lassen Berührungen durch.
        addChild(bridgeController)
        bridgeController.view.frame = view.bounds
        bridgeController.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.insertSubview(bridgeController.view, at: 0)
        bridgeController.didMove(toParent: self)
        bridgeController.root = self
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

    func showBar(_ visible: Bool) {
        tabBar.isHidden = !visible
    }

    // Der Behälter, in dem UITabBarController die (leeren) Tab-Inhalte zeigt, liegt
    // über der Webansicht -- ohne Berührungen, sonst wäre die Webansicht nicht bedienbar.
    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        for sub in view.subviews where sub !== tabBar && sub !== bridgeController.view {
            sub.isUserInteractionEnabled = false
        }
    }

    /// Bereiche setzen (vom Plugin aufgerufen, Hauptthread).
    func configure(tabs: [[String: Any]], active: Int, dark: Bool? = nil) {
        // Hell/Dunkel folgt der Wahl in der App (Konto → Darstellung), nicht nur dem System.
        // Nur die Leiste, nicht die Webansicht – sonst bliebe „System“ in der Web-Oberfläche hängen.
        if let dark { tabBar.overrideUserInterfaceStyle = dark ? .dark : .light }
        let same = tabs.compactMap { $0["path"] as? String } == paths
        if !same {
            paths = tabs.compactMap { $0["path"] as? String }
            viewControllers = tabs.enumerated().map { index, tab in
                let vc = PassThroughController()
                let symbol = tab["symbol"] as? String ?? "circle"
                let item = UITabBarItem(
                    title: tab["title"] as? String ?? "",
                    image: UIImage(systemName: symbol),
                    selectedImage: UIImage(systemName: symbol + ".fill") ?? UIImage(systemName: symbol)
                )
                item.tag = index
                vc.tabBarItem = item
                return vc
            }
        }
        for (index, tab) in tabs.enumerated() where index < (viewControllers?.count ?? 0) {
            let badge = tab["badge"] as? Int ?? 0
            viewControllers?[index].tabBarItem.badgeValue = badge > 0 ? (badge > 99 ? "99+" : String(badge)) : nil
        }
        if active >= 0, active < paths.count, selectedIndex != active { selectedIndex = active }
        showBar(true)
    }

    func tabBarController(_ tabBarController: UITabBarController, didSelect viewController: UIViewController) {
        guard let index = viewControllers?.firstIndex(of: viewController), index < paths.count else { return }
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

/// Leerer Tab-Inhalt: durchsichtig und ohne Berührungen, damit die Webansicht dahinter bedienbar bleibt.
final class PassThroughController: UIViewController {
    override func loadView() {
        let v = UIView()
        v.backgroundColor = .clear
        v.isUserInteractionEnabled = false
        view = v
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

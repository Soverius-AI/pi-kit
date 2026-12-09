import AuthenticationServices
import Capacitor
import Security
import UIKit
import WebKit

final class MobileCloudViewController: CAPBridgeViewController {
    let appLock = AppLock()
    var launchNotification: JSObject?

    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(AppLockPlugin())
        bridge?.registerPluginInstance(MobileCloudPlugin())
        bridge?.registerPluginInstance(DirectRemotePlugin())
    }
}

enum NativeText: String, CaseIterable {
    case appLockTitle, appLockUnlock, appLockPrompt, appLockEnable, appLockDisable, appLockTryAgain, workbenchClose
    case workbenchLoading, workbenchErrorTitle, workbenchErrorMessage, workbenchErrorCertificate, workbenchBack

    private static let prefix = "pi-kit.native-text."

    var text: String {
        UserDefaults.standard.string(forKey: Self.prefix + rawValue) ?? builtIn
    }

    private var builtIn: String {
        switch self {
        case .appLockTitle: return "pi-kit Remote is locked"
        case .appLockUnlock: return "Unlock"
        case .appLockPrompt: return "Unlock your pi-kit sessions."
        case .appLockEnable: return "Turn on App lock for pi-kit Remote."
        case .appLockDisable: return "Turn off App lock for pi-kit Remote."
        case .appLockTryAgain: return "Use your device biometrics or passcode to unlock."
        case .workbenchClose: return "Close pi-kit workbench"
        case .workbenchLoading: return "Opening workbench…"
        case .workbenchErrorTitle: return "Couldn’t open the workbench"
        case .workbenchErrorMessage: return "Check your connection, then open the session again."
        case .workbenchErrorCertificate: return "pi-kit couldn’t verify the server’s certificate."
        case .workbenchBack: return "Back to sessions"
        }
    }

    static func store(_ call: CAPPluginCall) {
        for item in allCases {
            guard let value = call.getString(item.rawValue), !value.isEmpty, value.count <= 200 else { continue }
            UserDefaults.standard.set(value, forKey: prefix + item.rawValue)
        }
    }
}

@objc(MobileCloudPlugin)
final class MobileCloudPlugin: CAPPlugin, CAPBridgedPlugin, ASWebAuthenticationPresentationContextProviding {
    let identifier = "MobileCloudPlugin"
    let jsName = "MobileCloud"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "setNativeTexts", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "signIn", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "takeLaunchNotification", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "load", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "save", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clear", returnType: CAPPluginReturnPromise)
    ].compactMap { $0 }

    private var authenticationSession: ASWebAuthenticationSession?
    private let callbackScheme = "ai.soverius.pikit.remote"
    private let keychainItem: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: "ai.soverius.pikit.remote",
        kSecAttrAccount as String: "cloud-session"
    ]

    @objc func takeLaunchNotification(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            let controller = self.bridge?.viewController as? MobileCloudViewController
            let notification = controller?.launchNotification
            controller?.launchNotification = nil
            call.resolve(notification ?? [:])
        }
    }

    @objc func setNativeTexts(_ call: CAPPluginCall) {
        NativeText.store(call)
        call.resolve()
    }

    @objc func signIn(_ call: CAPPluginCall) {
        guard let address = call.getString("url"),
              let url = URL(string: address),
              url.scheme == "https", url.path == "/api/remote/auth/mobile/login" else {
            call.reject("Invalid work sign-in address.", "sign-in.address-invalid")
            return
        }
        DispatchQueue.main.async {
            guard self.authenticationSession == nil else {
                call.reject("Work sign-in is already open.", "sign-in.already-open")
                return
            }
            guard self.bridge?.viewController?.view.window != nil else {
                call.reject("Could not open work sign-in.", "sign-in.not-opened")
                return
            }
            let session = ASWebAuthenticationSession(url: url, callbackURLScheme: self.callbackScheme) { [weak self] callback, error in
                DispatchQueue.main.async {
                    self?.authenticationSession = nil
                    if let callback {
                        call.resolve(["callback": callback.absoluteString])
                    } else if (error as? ASWebAuthenticationSessionError)?.code == .canceledLogin {
                        call.resolve()
                    } else {
                        call.reject("Could not finish work sign-in.", "sign-in.not-finished")
                    }
                }
            }
            session.presentationContextProvider = self
            self.authenticationSession = session
            if !session.start() {
                self.authenticationSession = nil
                call.reject("Could not open work sign-in.", "sign-in.not-opened")
            }
        }
    }

    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        bridge?.viewController?.view.window ?? ASPresentationAnchor()
    }

    @objc func load(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let controller = self.bridge?.viewController as? MobileCloudViewController else {
                call.reject("Could not open the saved Cloud session.", "session.unavailable")
                return
            }
            controller.appLock.whenUnlocked { self.loadSession(call) }
        }
    }

    private func loadSession(_ call: CAPPluginCall) {
        var query = keychainItem
        query[kSecReturnData as String] = true
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        if status == errSecItemNotFound {
            call.resolve()
        } else if status == errSecSuccess, let data = item as? Data, let value = String(data: data, encoding: .utf8) {
            call.resolve(["value": value])
        } else if status == errSecSuccess {
            call.reject("The saved Cloud session is damaged.", "session.corrupt")
        } else {
            call.reject("Could not read the saved Cloud session.", "session.not-read")
        }
    }

    @objc func save(_ call: CAPPluginCall) {
        guard let value = call.getString("value"), value.utf8.count <= 4096 else {
            call.reject("Invalid Cloud session.", "session.invalid")
            return
        }
        let data = Data(value.utf8)
        let attributes: [String: Any] = [kSecValueData as String: data]
        var status = SecItemUpdate(keychainItem as CFDictionary, attributes as CFDictionary)
        if status == errSecItemNotFound {
            var item = keychainItem
            item[kSecValueData as String] = data
            item[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
            status = SecItemAdd(item as CFDictionary, nil)
        }
        if status == errSecSuccess { call.resolve() }
        else { call.reject("Could not save the Cloud session.", "session.not-saved") }
    }

    @objc func clear(_ call: CAPPluginCall) {
        let status = SecItemDelete(keychainItem as CFDictionary)
        if status == errSecSuccess || status == errSecItemNotFound { call.resolve() }
        else { call.reject("Could not remove the saved Cloud session.", "session.not-removed") }
    }
}

@objc(DirectRemotePlugin)
final class DirectRemotePlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "DirectRemotePlugin"
    let jsName = "DirectRemote"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "open", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openCloud", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "closeWorkbench", returnType: CAPPluginReturnPromise)
    ].compactMap { $0 }

    @objc func open(_ call: CAPPluginCall) {
        guard let address = call.getString("url"), let url = URL(string: address),
              url.scheme == "https", let host = url.host,
              host.range(of: #"^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.ts\.net$"#,
                         options: .regularExpression) != nil,
              url.user == nil, url.password == nil, url.query == nil,
              (1...65535).contains(url.port ?? 443),
              url.path == "/" || url.path == "/phone",
              url.fragment == nil || (url.path == "/phone" &&
                  url.fragment?.range(of: #"^[A-Z2-7]{12}$"#, options: .regularExpression) != nil) else {
            call.reject("Invalid pairing link.", "direct.address-invalid")
            return
        }
        show(url, ticket: nil, call: call)
    }

    @objc func openCloud(_ call: CAPPluginCall) {
        guard let address = call.getString("url"), let url = URL(string: address), url.scheme == "https",
              url.host != nil, url.user == nil, url.password == nil, url.fragment == nil,
              url.path.range(of: #"^/workbench/[a-f0-9-]{36}$"#, options: .regularExpression) != nil,
              let ticket = call.getString("token"),
              ticket.range(of: #"^[A-Za-z0-9_-]{43}$"#, options: .regularExpression) != nil else {
            call.reject("Invalid Cloud workbench address.", "workbench.address-invalid")
            return
        }
        show(url, ticket: ticket, call: call)
    }

    @objc func closeWorkbench(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let navigation = self.bridge?.viewController?.presentedViewController as? UINavigationController,
                  navigation.viewControllers.first is DirectWorkbenchViewController else {
                call.resolve()
                return
            }
            navigation.dismiss(animated: false) { call.resolve() }
        }
    }

    private func show(_ url: URL, ticket: String?, call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let presenter = self.bridge?.viewController as? MobileCloudViewController else {
                call.reject("Could not open the workbench.", "workbench.unavailable")
                return
            }
            presenter.appLock.whenUnlocked { [weak presenter] in
                guard let presenter, presenter.presentedViewController == nil else {
                    call.reject("A workbench is already open.", "workbench.already-open")
                    return
                }
                let workbench = DirectWorkbenchViewController(origin: url, ticket: ticket)
                let navigation = UINavigationController(rootViewController: workbench)
                navigation.overrideUserInterfaceStyle = .dark
                navigation.modalPresentationStyle = .fullScreen
                presenter.present(navigation, animated: true)
                call.resolve()
            }
        }
    }
}

/** The approved host serves its own application here. This view has no Capacitor bridge. */
private final class DirectWorkbenchViewController: UIViewController, WKNavigationDelegate {
    private static let background = UIColor(white: 0.0784, alpha: 1)
    private static let accent = UIColor(red: 0.914, green: 0.706, blue: 0.298, alpha: 1)
    private let origin: URL
    private let ticket: String?
    private let status = UIView()
    private let progress = UIActivityIndicatorView(style: .large)
    private let statusTitle = UILabel()
    private let statusMessage = UILabel()
    private let back = UIButton(type: .system)
    private weak var browser: WKWebView?
    private var failed = false

    init(origin: URL, ticket: String?) {
        self.origin = origin
        self.ticket = ticket
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { nil }

    override func viewDidLoad() {
        super.viewDidLoad()
        navigationItem.rightBarButtonItem = UIBarButtonItem(
            barButtonSystemItem: .close, target: self, action: #selector(close)
        )
        navigationItem.rightBarButtonItem?.accessibilityLabel = NativeText.workbenchClose.text
        view.backgroundColor = Self.background
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .default()
        configuration.allowsInlineMediaPlayback = true
        let browser = WKWebView(frame: .zero, configuration: configuration)
        browser.navigationDelegate = self
        browser.translatesAutoresizingMaskIntoConstraints = false
        browser.accessibilityElementsHidden = true
        self.browser = browser
        view.addSubview(browser)
        showStatus()
        NSLayoutConstraint.activate([
            browser.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            browser.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            browser.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            browser.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            status.topAnchor.constraint(equalTo: browser.topAnchor),
            status.bottomAnchor.constraint(equalTo: browser.bottomAnchor),
            status.leadingAnchor.constraint(equalTo: browser.leadingAnchor),
            status.trailingAnchor.constraint(equalTo: browser.trailingAnchor)
        ])
        var request = URLRequest(url: origin)
        if let ticket { request.setValue("Workbench " + ticket, forHTTPHeaderField: "Authorization") }
        browser.load(request)
    }

    @objc private func close() { dismiss(animated: true) }

    private func showStatus() {
        status.backgroundColor = Self.background
        status.translatesAutoresizingMaskIntoConstraints = false
        progress.color = Self.accent
        progress.startAnimating()
        statusTitle.text = NativeText.workbenchLoading.text
        statusTitle.font = .preferredFont(forTextStyle: .title2)
        statusTitle.adjustsFontForContentSizeCategory = true
        statusTitle.textColor = .white
        statusTitle.numberOfLines = 0
        statusTitle.textAlignment = .center
        statusTitle.accessibilityTraits.insert(.header)
        statusMessage.font = .preferredFont(forTextStyle: .subheadline)
        statusMessage.adjustsFontForContentSizeCategory = true
        statusMessage.textColor = UIColor(red: 0.714, green: 0.675, blue: 0.612, alpha: 1)
        statusMessage.numberOfLines = 0
        statusMessage.textAlignment = .center
        statusMessage.isHidden = true
        var button = UIButton.Configuration.filled()
        button.title = NativeText.workbenchBack.text
        button.baseBackgroundColor = Self.accent
        button.baseForegroundColor = .black
        button.contentInsets = NSDirectionalEdgeInsets(top: 12, leading: 28, bottom: 12, trailing: 28)
        back.configuration = button
        back.addAction(UIAction { [weak self] _ in self?.close() }, for: .touchUpInside)
        back.isHidden = true
        let stack = UIStackView(arrangedSubviews: [progress, statusTitle, statusMessage, back])
        stack.axis = .vertical
        stack.alignment = .center
        stack.spacing = 16
        stack.translatesAutoresizingMaskIntoConstraints = false
        status.addSubview(stack)
        view.addSubview(status)
        NSLayoutConstraint.activate([
            back.heightAnchor.constraint(greaterThanOrEqualToConstant: 44),
            stack.centerYAnchor.constraint(equalTo: status.safeAreaLayoutGuide.centerYAnchor),
            stack.leadingAnchor.constraint(equalTo: status.safeAreaLayoutGuide.leadingAnchor, constant: 24),
            stack.trailingAnchor.constraint(equalTo: status.safeAreaLayoutGuide.trailingAnchor, constant: -24)
        ])
    }

    private func fail(_ reason: NativeText) {
        guard !failed else { return }
        failed = true
        browser?.accessibilityElementsHidden = true
        progress.stopAnimating()
        progress.isHidden = true
        statusTitle.text = NativeText.workbenchErrorTitle.text
        statusMessage.text = reason.text
        statusMessage.isHidden = false
        back.isHidden = false
        status.isHidden = false
        UIAccessibility.post(notification: .screenChanged, argument: statusTitle)
    }

    private func report(_ error: Error) {
        let failure = error as NSError
        if failure.domain == NSURLErrorDomain && failure.code == NSURLErrorCancelled { return }
        if failure.domain == "WebKitErrorDomain" && failure.code == 102 { return }
        let certificate = failure.domain == NSURLErrorDomain && [
            NSURLErrorServerCertificateHasBadDate, NSURLErrorServerCertificateUntrusted,
            NSURLErrorServerCertificateHasUnknownRoot, NSURLErrorServerCertificateNotYetValid
        ].contains(failure.code)
        fail(certificate ? .workbenchErrorCertificate : .workbenchErrorMessage)
    }

    func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) {
        guard !failed else { return }
        status.isHidden = true
        view.accessibilityElementsHidden = false
    }

    func webView(_ view: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        report(error)
    }

    func webView(_ view: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        report(error)
    }

    func webView(_ view: WKWebView, decidePolicyFor response: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        if response.isForMainFrame, let answer = response.response as? HTTPURLResponse, answer.statusCode >= 400 {
            fail(.workbenchErrorMessage)
        }
        decisionHandler(.allow)
    }

    func webView(_ view: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let frame = action.targetFrame else { decisionHandler(.cancel); return }
        guard frame.isMainFrame else { decisionHandler(.allow); return }
        let target = action.request.url
        let sameHost = target?.scheme == "https" && target?.host == origin.host &&
            (target?.port ?? 443) == (origin.port ?? 443) && target?.user == nil && target?.password == nil
        decisionHandler(sameHost ? .allow : .cancel)
    }
}

import Capacitor
import LocalAuthentication
import UIKit

@MainActor
final class AppLock {
    private static let preference = "pi-kit.app-lock.enabled"
    private(set) var enabled = UserDefaults.standard.bool(forKey: AppLock.preference)
    private var locked: Bool
    private var active = false
    private weak var appWindow: UIWindow?
    private var cover: UIWindow?
    private var screen: AppLockScreen?
    private var authentication: LAContext?
    private var waiting: [() -> Void] = []

    init() {
        locked = enabled
    }

    var settings: JSObject {
        let context = LAContext()
        let available = context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil)
        let method: String
        switch context.biometryType {
        case .faceID: method = "Face ID"
        case .touchID: method = "Touch ID"
        case .opticID: method = "Optic ID"
        default: method = "Biometrics"
        }
        return ["enabled": enabled, "available": available, "method": method]
    }

    func attach(to window: UIWindow) {
        appWindow = window
        if let scene = window.windowScene {
            active = scene.activationState == .foregroundActive
        }
        updateCover()
    }

    func becameActive() {
        active = true
        updateCover()
        releaseWaiting()
    }

    func willResignActive() {
        active = false
        updateCover()
    }

    func enteredBackground() {
        if enabled { locked = true }
        authentication?.invalidate()
        updateCover()
    }

    func whenUnlocked(_ action: @escaping () -> Void) {
        if !enabled || (active && !locked) {
            action()
        } else {
            waiting.append(action)
        }
    }

    func changeEnabled(_ requested: Bool, call: CAPPluginCall) {
        guard requested != enabled else {
            call.resolve(settings)
            return
        }
        guard !locked, active, authentication == nil else {
            call.reject("Unlock pi-kit before changing App lock.", "app-lock.locked")
            return
        }
        if requested && settings["available"] as? Bool != true {
            call.reject("Set up biometrics in Settings first.", "app-lock.biometrics-missing")
            return
        }
        let reason = requested ? NativeText.appLockEnable.text : NativeText.appLockDisable.text
        authenticate(reason) { result in
            if result == .success {
                UserDefaults.standard.set(requested, forKey: Self.preference)
                self.enabled = requested
                self.locked = false
                self.updateCover()
                self.releaseWaiting()
            }
            if result == .failed {
                call.reject("Could not verify your device unlock.", "app-lock.not-verified")
            } else {
                call.resolve(self.settings)
            }
        }
    }

    private func unlock() {
        guard locked, active, authentication == nil else { return }
        screen?.message.text = nil
        authenticate(NativeText.appLockPrompt.text) { result in
            if result == .success {
                self.locked = false
                self.updateCover()
                self.releaseWaiting()
            } else if result == .failed {
                self.screen?.message.text = NativeText.appLockTryAgain.text
            }
        }
    }

    private enum AuthenticationResult { case success, cancelled, failed }

    private func authenticate(_ reason: String, completion: @escaping (AuthenticationResult) -> Void) {
        let context = LAContext()
        guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: nil) else {
            completion(.failed)
            return
        }
        authentication = context
        screen?.unlockButton.isEnabled = false
        context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) { success, error in
            let code = (error as? LAError)?.code
            let cancelled = code == .userCancel || code == .systemCancel || code == .appCancel
            DispatchQueue.main.async { [weak self] in
                guard let self, self.authentication === context else { return }
                self.authentication = nil
                self.screen?.unlockButton.isEnabled = true
                completion(success ? .success : cancelled ? .cancelled : .failed)
            }
        }
    }

    private func releaseWaiting() {
        guard !enabled || (active && !locked) else { return }
        let actions = waiting
        waiting.removeAll()
        actions.forEach { whenUnlocked($0) }
    }

    private func updateCover() {
        guard enabled && (locked || !active) else {
            guard let cover else { return }
            cover.isHidden = true
            self.cover = nil
            screen = nil
            appWindow?.accessibilityElementsHidden = false
            if active { appWindow?.makeKey() }
            return
        }
        if cover == nil, let scene = appWindow?.windowScene {
            let screen = AppLockScreen()
            screen.unlockButton.addAction(UIAction { [weak self] _ in self?.unlock() }, for: .touchUpInside)
            let window = UIWindow(windowScene: scene)
            window.windowLevel = .alert
            window.rootViewController = screen
            self.screen = screen
            cover = window
            appWindow?.accessibilityElementsHidden = true
        }
        cover?.makeKeyAndVisible()
    }
}

private final class AppLockScreen: UIViewController {
    let unlockButton = UIButton(type: .system)
    let message = UILabel()

    override func viewDidLoad() {
        super.viewDidLoad()
        overrideUserInterfaceStyle = .dark
        view.backgroundColor = UIColor(white: 0.0784, alpha: 1)
        view.accessibilityViewIsModal = true

        let logo = UIImageView(image: UIImage(named: "Splash"))
        logo.contentMode = .scaleAspectFit
        let title = UILabel()
        title.text = NativeText.appLockTitle.text
        title.font = .preferredFont(forTextStyle: .title2)
        title.adjustsFontForContentSizeCategory = true
        title.numberOfLines = 0
        title.textAlignment = .center
        title.accessibilityTraits.insert(.header)
        var button = UIButton.Configuration.filled()
        button.title = NativeText.appLockUnlock.text
        button.baseBackgroundColor = UIColor(red: 0.914, green: 0.706, blue: 0.298, alpha: 1)
        button.baseForegroundColor = .black
        button.contentInsets = NSDirectionalEdgeInsets(top: 12, leading: 32, bottom: 12, trailing: 32)
        unlockButton.configuration = button
        message.font = .preferredFont(forTextStyle: .footnote)
        message.adjustsFontForContentSizeCategory = true
        message.textColor = .secondaryLabel
        message.numberOfLines = 0
        message.textAlignment = .center

        let stack = UIStackView(arrangedSubviews: [logo, title, unlockButton, message])
        stack.axis = .vertical
        stack.alignment = .center
        stack.spacing = 16
        stack.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(stack)
        NSLayoutConstraint.activate([
            logo.widthAnchor.constraint(equalToConstant: 64),
            logo.heightAnchor.constraint(equalToConstant: 64),
            unlockButton.heightAnchor.constraint(greaterThanOrEqualToConstant: 44),
            title.widthAnchor.constraint(lessThanOrEqualTo: stack.widthAnchor),
            message.widthAnchor.constraint(lessThanOrEqualTo: stack.widthAnchor),
            stack.centerXAnchor.constraint(equalTo: view.safeAreaLayoutGuide.centerXAnchor),
            stack.centerYAnchor.constraint(equalTo: view.safeAreaLayoutGuide.centerYAnchor),
            stack.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor, constant: 24),
            stack.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor, constant: -24),
        ])
    }
}

@objc(AppLockPlugin)
final class AppLockPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "AppLockPlugin"
    let jsName = "AppLock"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "state", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setEnabled", returnType: CAPPluginReturnPromise)
    ].compactMap { $0 }

    @objc func state(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let controller = self.bridge?.viewController as? MobileCloudViewController else {
                call.reject("App lock is unavailable.", "app-lock.unavailable")
                return
            }
            call.resolve(controller.appLock.settings)
        }
    }

    @objc func setEnabled(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let enabled = call.getBool("enabled") else {
                call.reject("Choose an App lock setting.", "app-lock.setting-missing")
                return
            }
            guard let controller = self.bridge?.viewController as? MobileCloudViewController else {
                call.reject("App lock is unavailable.", "app-lock.unavailable")
                return
            }
            controller.appLock.changeEnabled(enabled, call: call)
        }
    }
}

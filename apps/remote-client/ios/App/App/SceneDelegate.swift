import UIKit
import Capacitor
import UserNotifications

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    private var appLock: AppLock? {
        (window?.rootViewController as? MobileCloudViewController)?.appLock
    }

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }

        let controller = MobileCloudViewController()
        if let response = connectionOptions.notificationResponse,
           response.actionIdentifier == UNNotificationDefaultActionIdentifier {
            let request = response.notification.request
            let payload = JSTypes.coerceDictionaryToJSObject(request.content.userInfo) ?? [:]
            controller.launchNotification = [
                "id": request.identifier,
                "data": payload["cap_extra"] ?? payload
            ]
        }
        window = UIWindow(windowScene: windowScene)
        window?.rootViewController = controller
        window?.makeKeyAndVisible()
        if let window { controller.appLock.attach(to: window) }

        SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)
    }

    func sceneDidBecomeActive(_ scene: UIScene) {
        appLock?.becameActive()
    }

    func sceneWillResignActive(_ scene: UIScene) {
        appLock?.willResignActive()
    }

    func sceneDidEnterBackground(_ scene: UIScene) {
        appLock?.enteredBackground()
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        SceneDelegateProxy.shared.scene(scene, openURLContexts: URLContexts)
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        SceneDelegateProxy.shared.scene(scene, continue: userActivity)
    }
}
